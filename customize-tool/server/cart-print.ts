/**
 * The print file of a customer's design, drawn by the server (asked 2026-12-31) — the phone only uploads the small
 * preview.
 *
 *   1. public/uploads/:productId with the preview also carries `print` = { template: "<product>@v<n>", selection, size }.
 *      The job is written to ct_prints FIRST, then the answer carries `printUrl` = /print/<id>.png, which goes in the
 *      order (_ct_print). No job written → no printUrl → the phone makes the file itself, as before.
 *   2. Jobs are drawn one at a time (~20 s, up to ~2 GB, in a process of their own: print-worker), 3 tries, the reason
 *      kept. A timer (src/instrumentation.ts) picks up whatever a restart cut short.
 *   3. /print/<id>.png (src/app/print) sends to the file once it is there, says "being made" until then, and is never
 *      cached — a CDN url opened too early answered 404 for minutes after the file was there.
 *   4. GET public/prints-health counts what failed or hangs; an IDE routine reads it and tells the owner on Telegram.
 *
 * CT_SERVER_PRINT: off = the phone makes every file · photo = products without text and khuôn in · khuon = also those
 * with a khuôn in · anything else / unset = all.
 */

import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { NextResponse } from "next/server";
import { aiAlerts } from "./ai-styles";
import { CT_CONFIG, CT_TABLES } from "../config";
import type { CtCart, CtSelection, CtTemplate } from "../types";
import { jsonError, publicJson } from "./handlers";
import { readImageInfo } from "./image-size";
import { r2KeyOfUrl, r2PublicUrl, r2Put, r2StorefrontUrl } from "./r2";
import { ctServiceClient, type CtServiceClient, type CtSession } from "./supabase";

const TRIES = 3;
const RETRY_MS = [0, 15_000, 60_000];
const WORKER_TIMEOUT_MS = 5 * 60_000;
const SWEEP_EVERY_MS = 60_000;
const SWEEP_DAYS = 7;
/** A job waiting longer than this is reported like a failed one. */
const STUCK_MS = 20 * 60_000;
/** More waiting than this: phones make their own files again until the queue is shorter. */
const MAX_WAITING = 150;
const MAX_SELECTION = 64 * 1024;
const LIMIT = { windowMs: 10 * 60_000, max: 40 };

interface PrintJob {
  id: string;
  product_id: string;
  template_version: number;
  selection: CtSelection;
  size: string | null;
  file_key: string;
  status: "pending" | "done" | "failed";
  error: string | null;
  created_at: string;
  updated_at: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const workerFile = () => path.join(/*turbopackIgnore: true*/ process.cwd(), "print-worker", "worker.mjs");

function mode(): string {
  return (process.env.CT_SERVER_PRINT ?? "").trim().toLowerCase();
}

/** Why the server does not draw this template's files now; null = it does. */
function refusal(template: CtTemplate): string | null {
  if (mode() === "off") return "Máy chủ đang tắt việc tạo file in (CT_SERVER_PRINT=off)";
  if (!existsSync(workerFile())) return "Bản đang chạy không có bộ dựng file in";
  const text = template.regions.some((r) => r.kind === "text");
  if (text && (mode() === "photo" || mode() === "khuon")) return "Mẫu có chữ chưa được bật tạo file in trên máy chủ";
  if (template.config.print && mode() === "photo") return "Mẫu có khuôn in chưa được bật tạo file in trên máy chủ";
  return null;
}

// ---------------------------------------------------------------- the link
const LINK = /\/print\/([0-9a-f-]{36})\.png$/i;

export function printLink(id: string): string {
  return `${(process.env.APP_URL ?? "").replace(/\/$/, "")}/print/${id}.png`;
}

/** The job of one of our own print links, null for any other url. */
export function printIdOf(url: unknown): string | null {
  if (typeof url !== "string") return null;
  const id = LINK.exec(url)?.[1];
  return id && UUID.test(id) && url === printLink(id) ? id : null;
}

const waitPage = (title: string, text: string, reload: boolean) =>
  `<!doctype html><html lang="vi"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${reload ? '<meta http-equiv="refresh" content="10">' : ""}<title>${title}</title><body style="font:16px/1.5 system-ui,sans-serif;color:#111;background:#fff;max-width:32rem;margin:20vh auto;padding:0 1rem"><h1 style="font-size:1.25rem">${title}</h1><p>${text}</p></body></html>`;

/** GET /print/<id>.png */
export async function servePrint(file: string): Promise<Response> {
  const headers = { "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" };
  const id = file.replace(/\.png$/i, "");
  const page = (status: number, title: string, text: string, reload = false) =>
    new Response(waitPage(title, text, reload), {
      status,
      headers: { ...headers, "Content-Type": "text/html; charset=utf-8", ...(reload ? { "Retry-After": "15" } : {}) },
    });
  if (!UUID.test(id)) return page(404, "Không có file in này", "Đường link không đúng.");
  const db = ctServiceClient();
  if (!db) return page(503, "Máy chủ đang bận", "Trang sẽ tự thử lại.", true);
  const { data, error } = await db.from(CT_TABLES.prints).select("status, file_key").eq("id", id).maybeSingle<Pick<PrintJob, "status" | "file_key">>();
  if (error) return page(503, "Máy chủ đang bận", "Trang sẽ tự thử lại.", true);
  if (!data) return page(404, "Không có file in này", "Đường link không đúng.");
  if (data.status === "done") return new Response(null, { status: 302, headers: { ...headers, Location: r2StorefrontUrl(data.file_key) ?? r2PublicUrl(data.file_key) } });
  // Not a 200: a program that downloads the link must not take this page for the picture.
  if (data.status === "failed") return page(503, "Chưa tạo được file in", "Mở FlexiPrint → «Giỏ hàng khách» để xem lý do và bấm «Tạo lại file in».");
  return page(503, "Đang tạo file in…", "Thường mất dưới 1 phút. Trang tự mở file khi xong.", true);
}

// ---------------------------------------------------------------- taking a job
const hits = new Map<string, number[]>();
function rateLimited(ip: string): boolean {
  const now = Date.now();
  const list = (hits.get(ip) ?? []).filter((t) => now - t < LIMIT.windowMs);
  const over = list.length >= LIMIT.max;
  if (!over) list.push(now);
  hits.set(ip, list);
  if (hits.size > 5000) hits.clear();
  return over;
}

async function templateOf(db: CtServiceClient, productId: string, version: number): Promise<CtTemplate> {
  const { data, error } = await db.from(CT_TABLES.templates).select("template").eq("product_id", productId).eq("version", version).maybeSingle<{ template: CtTemplate }>();
  if (error || !data) throw new Error(error?.message ?? `Không tìm thấy mẫu bản v${version}`);
  return data.template;
}

function versionOf(ref: unknown, productId: string): number {
  const [pid, v] = (typeof ref === "string" ? ref : "").split("@v");
  if (pid !== productId || !/^\d+$/.test(v ?? "")) throw new Error("Không rõ phiên bản mẫu khách đã dùng");
  return Number(v);
}

/** The selection comes from a public request: only this product's own uploads may be fetched. */
function checkPhotos(selection: CtSelection, productId: string): void {
  for (const v of Object.values(selection)) {
    if (v?.kind !== "photo" || !v.url) continue;
    if (!r2KeyOfUrl(v.url)?.includes(`-orders/${productId}/`)) throw new Error("Ảnh khách không nằm trong kho của sản phẩm");
  }
}

async function addJob(db: CtServiceClient, productId: string, version: number, selection: CtSelection, size: string | null): Promise<string> {
  const no = refusal(await templateOf(db, productId, version));
  if (no) throw new Error(no);
  checkPhotos(selection, productId);
  const id = randomUUID();
  const day = new Date().toISOString().slice(0, 10);
  const { error } = await db.from(CT_TABLES.prints).insert({
    id,
    product_id: productId,
    template_version: version,
    selection,
    size,
    file_key: `${CT_CONFIG.storagePrefix}-orders/${productId}/${day}/print-${id}.png`,
  });
  if (error) throw new Error(error.message);
  enqueue(db, id);
  return printLink(id);
}

/**
 * The `print` field sent with a preview: the job is kept and its link returned. undefined = not ours to draw (old page
 * code, switched off, busy, bad data) — the phone then makes the file as before, so an order never waits on this.
 */
export async function takePrintJob(productId: string, raw: unknown, ip: string): Promise<string | undefined> {
  if (typeof raw !== "string" || !raw || raw.length > MAX_SELECTION) return undefined;
  try {
    const body = JSON.parse(raw) as { template?: unknown; selection?: unknown; size?: unknown };
    if (!body.selection || typeof body.selection !== "object" || Array.isArray(body.selection)) return undefined;
    if (queue.ids.size >= MAX_WAITING || rateLimited(ip)) return undefined;
    const db = ctServiceClient();
    if (!db) return undefined;
    return await addJob(db, productId, versionOf(body.template, productId), body.selection as CtSelection, typeof body.size === "string" && body.size ? body.size.slice(0, 100) : null);
  } catch (e) {
    console.warn("[ct] print job not taken", productId, e instanceof Error ? e.message : e);
    return undefined;
  }
}

// ---------------------------------------------------------------- queue
interface Queue {
  ids: Set<string>;
  chain: Promise<void>;
  timer?: ReturnType<typeof setInterval>;
}
// instrumentation.ts and the API routes are separate bundles of one process: they share the queue here.
const holder = globalThis as unknown as { __ctPrints?: Queue };
const queue = (holder.__ctPrints ??= { ids: new Set(), chain: Promise.resolve() });

function enqueue(db: CtServiceClient, id: string): void {
  if (queue.ids.has(id)) return;
  queue.ids.add(id);
  queue.chain = queue.chain
    .then(() => run(db, id))
    .catch((e: unknown) => console.warn("[ct] print", id, e))
    .finally(() => queue.ids.delete(id));
}

async function mark(db: CtServiceClient, id: string, patch: Partial<PrintJob>): Promise<void> {
  const { error } = await db.from(CT_TABLES.prints).update({ ...patch, updated_at: new Date().toISOString() }).eq("id", id);
  // Still "pending" in the table: the timer takes it again.
  if (error) throw new Error(error.message);
}

async function sweep(): Promise<void> {
  const db = ctServiceClient();
  if (!db) return;
  const { data } = await db
    .from(CT_TABLES.prints)
    .select("id")
    .eq("status", "pending")
    .gte("created_at", new Date(Date.now() - SWEEP_DAYS * 86_400_000).toISOString())
    .order("created_at")
    .limit(MAX_WAITING)
    .returns<Array<{ id: string }>>();
  for (const j of data ?? []) enqueue(db, j.id);
}

/** Started once with the server (src/instrumentation.ts). */
export function startPrintTimer(): void {
  if (queue.timer) return;
  const tick = () => void sweep().catch((e: unknown) => console.warn("[ct] print sweep", e));
  queue.timer = setInterval(tick, SWEEP_EVERY_MS);
  queue.timer.unref?.();
  setTimeout(tick, 5_000).unref?.();
}

async function run(db: CtServiceClient, id: string): Promise<void> {
  const { data: job, error } = await db.from(CT_TABLES.prints).select("*").eq("id", id).maybeSingle<PrintJob>();
  if (error || !job) throw new Error(error?.message ?? "Không còn việc này");
  if (job.status !== "pending") return;
  let reason = "";
  for (let attempt = 0; attempt < TRIES; attempt++) {
    if (RETRY_MS[attempt]) await new Promise((r) => setTimeout(r, RETRY_MS[attempt]));
    try {
      const template = await templateOf(db, job.product_id, job.template_version);
      const png = await draw(template, job.selection, job.size);
      if (!readImageInfo(png)) throw new Error("File in dựng ra không phải ảnh");
      await r2Put(job.file_key, png, "image/png");
      await mark(db, id, { status: "done", error: null });
      return;
    } catch (e) {
      reason = (e instanceof Error ? e.message : String(e)).slice(0, 500);
      console.warn(`[ct] print ${id} (try ${attempt + 1}/${TRIES}): ${reason}`);
    }
  }
  await mark(db, id, { status: "failed", error: reason });
}

async function draw(template: CtTemplate, selection: CtSelection, size: string | null): Promise<Buffer> {
  const dir = await mkdtemp(path.join(tmpdir(), "ct-print-"));
  try {
    const job = path.join(dir, "job.json");
    const out = path.join(dir, "print.png");
    await writeFile(job, JSON.stringify({ template, selection, size }));
    await new Promise<void>((resolve, reject) => {
      const child = spawn(process.execPath, [workerFile(), job, out], { stdio: ["ignore", "ignore", "pipe"], timeout: WORKER_TIMEOUT_MS, windowsHide: true });
      let err = "";
      child.stderr.on("data", (d: Buffer) => (err = (err + d.toString()).slice(-4000)));
      child.on("error", reject);
      child.on("close", (code, signal) => {
        if (code === 0) resolve();
        else reject(new Error(signal ? `Dựng file in bị dừng (${signal})` : [/Error: (.+)/.exec(err)?.[1] ?? `Dựng file in lỗi (mã ${code})`, /[why] (.+)/.exec(err)?.[1]].filter(Boolean).join(" — ")));
      });
    });
    return await readFile(out);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------- the carts page
/** print_status / print_error of carts whose files are jobs here (the older ones keep their own columns). */
export async function withPrintStatus<T extends Pick<CtCart, "print_urls" | "print_status" | "print_error">>(carts: T[]): Promise<T[]> {
  const ids = [...new Set(carts.flatMap((c) => c.print_urls.map(printIdOf)).filter((id): id is string => !!id))];
  const db = ids.length ? ctServiceClient() : null;
  if (!db) return carts;
  const jobs = new Map<string, Pick<PrintJob, "status" | "error">>();
  for (let i = 0; i < ids.length; i += 100) {
    const { data } = await db.from(CT_TABLES.prints).select("id, status, error").in("id", ids.slice(i, i + 100)).returns<Array<Pick<PrintJob, "id" | "status" | "error">>>();
    for (const j of data ?? []) jobs.set(j.id, j);
  }
  return carts.map((c) => {
    const mine = c.print_urls.map((u) => jobs.get(printIdOf(u) ?? "")).filter((j) => !!j);
    if (!mine.length) return c;
    const failed = mine.find((j) => j.status === "failed");
    return { ...c, print_status: failed ? "failed" : mine.some((j) => j.status === "pending") ? "pending" : "done", print_error: failed?.error ?? null };
  });
}

function selectionsOf(properties: CtCart["properties"]): CtSelection[] {
  const prop = (name: string) => properties.find(([k]) => k === name)?.[1];
  const many = prop("_ct_selections");
  const one = prop("_ct_selection");
  if (!many && !one) throw new Error("Giỏ không lưu lựa chọn của khách");
  try {
    return many ? (JSON.parse(many) as CtSelection[]) : [JSON.parse(one!) as CtSelection];
  } catch {
    throw new Error("Lựa chọn của khách lưu bị cụt, không đọc được");
  }
}

/**
 * POST carts/:id/print — «Tạo lại file in» (MCP remake_cart_print). Files that are jobs are drawn again under the same
 * link (the order's); a file the phone never delivered gets a job and its link is put on the cart.
 */
export async function remakeCartPrint(_s: CtSession, id: string): Promise<NextResponse> {
  const db = ctServiceClient();
  if (!db) return jsonError("SUPABASE_SERVICE_ROLE_KEY chưa được cấu hình", 501);
  const { data: cart, error } = await db.from(CT_TABLES.carts).select("id, product_id, print_urls, properties").eq("id", id).maybeSingle<Pick<CtCart, "id" | "product_id" | "print_urls" | "properties">>();
  if (error) return jsonError(error.message, 500);
  if (!cart) return jsonError("Không tìm thấy giỏ này", 404);
  try {
    const selections = selectionsOf(cart.properties);
    const version = versionOf(cart.properties.find(([k]) => k === "_ct_template")?.[1], cart.product_id);
    const urls: string[] = [];
    for (const [i, selection] of selections.entries()) {
      const job = printIdOf(cart.print_urls[i]);
      if (job) {
        await mark(db, job, { status: "pending", error: null });
        enqueue(db, job);
        urls.push(cart.print_urls[i]);
      } else urls.push(await addJob(db, cart.product_id, version, selection, null));
    }
    const { error: saved } = await db.from(CT_TABLES.carts).update({ print_urls: urls, print_status: null, print_error: null }).eq("id", id);
    if (saved) return jsonError(saved.message, 500);
  } catch (e) {
    return jsonError(e instanceof Error ? e.message : String(e), 409);
  }
  return NextResponse.json({ ok: true, print_status: "pending" }, { status: 202 });
}

/**
 * GET public/prints-health — for the routine that alerts the owner: files that failed or hang, last 7 days. Public, so
 * only the first 8 characters of an id (not enough to open the file) and no customer data.
 */
export async function printsHealth(): Promise<NextResponse> {
  const db = ctServiceClient();
  if (!db) return publicJson({ error: "no database" }, 501);
  const { data, error } = await db
    .from(CT_TABLES.prints)
    .select("id, product_id, status, created_at, updated_at")
    .neq("status", "done")
    .gte("created_at", new Date(Date.now() - SWEEP_DAYS * 86_400_000).toISOString())
    .order("created_at")
    .limit(200)
    .returns<Array<Pick<PrintJob, "id" | "product_id" | "status" | "created_at" | "updated_at">>>();
  if (error) return publicJson({ error: "database" }, 503);
  const bad = (data ?? []).filter((j) => j.status === "failed" || Date.now() - Date.parse(j.updated_at) > STUCK_MS);
  const { data: products } = bad.length ? await db.from(CT_TABLES.products).select("id, sku, name").in("id", [...new Set(bad.map((j) => j.product_id))]).returns<Array<{ id: string; sku: string | null; name: string }>>() : { data: [] };
  const name = new Map((products ?? []).map((p) => [p.id, p.sku || p.name]));
  return publicJson(
    { waiting: (data ?? []).filter((j) => j.status === "pending").length, bad: bad.map((j) => ({ id: j.id.slice(0, 8), product: name.get(j.product_id) ?? "", status: j.status, at: j.updated_at })), ai: await aiAlerts() },
    200,
    { "Cache-Control": "no-store" },
  );
}
