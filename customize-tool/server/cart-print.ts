/**
 * The print file of a storefront cart, drawn by the server (asked 2026-12-31; pilot products: lib/server-print.ts).
 *
 * The phone only uploads the small preview. Its answer carries `printUrl` — where the print file WILL be (the
 * preview's own key, preview-… → print-….png) — so the order gets its _ct_print line at once and the customer never
 * waits. The cart row (server/carts.ts) then queues the drawing here: one at a time, 3 tries, the reason kept.
 */

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { NextResponse } from "next/server";
import { CT_TABLES } from "../config";
import { serverPrints } from "../lib/server-print";
import type { CtCart, CtSelection, CtTemplate } from "../types";
import { jsonError } from "./handlers";
import { readImageInfo } from "./image-size";
import { r2KeyOfUrl, r2PublicUrl, r2Put } from "./r2";
import { ctServiceClient, type CtServiceClient, type CtSession } from "./supabase";

const TRIES = 3;
const RETRY_MS = [0, 15_000, 60_000];
const WORKER_TIMEOUT_MS = 4 * 60_000;
const SWEEP_EVERY_MS = 60_000;
const SWEEP_DAYS = 7;

type Row = Pick<CtCart, "id" | "product_id" | "preview_urls" | "print_urls" | "properties">;
const ROW = "id, product_id, preview_urls, print_urls, properties";

const workerFile = () => path.join(/*turbopackIgnore: true*/ process.cwd(), "print-worker", "worker.mjs");

/** On for this product: a pilot, not switched off (CT_SERVER_PRINT=off), and the worker is in this build. */
export function serverPrintOn(productId: string): boolean {
  return serverPrints(productId) && process.env.CT_SERVER_PRINT !== "off" && existsSync(workerFile());
}

/** The key the print file of this preview gets; null = not a preview of that product. */
function printKeyOf(previewUrl: string, productId: string): string | null {
  const key = r2KeyOfUrl(previewUrl);
  if (!key || !key.includes(`-orders/${productId}/`)) return null;
  const out = key.replace(/\/preview-([0-9a-f-]{36})\.\w+$/, "/print-$1.png");
  return out === key ? null : out;
}

/** What the preview upload answers next to its url (undefined = the phone makes the file, as before). */
export function printUrlFor(productId: string, previewUrl: string): string | undefined {
  if (!serverPrintOn(productId)) return undefined;
  const key = printKeyOf(previewUrl, productId);
  return key ? r2PublicUrl(key) : undefined;
}

// ---------------------------------------------------------------- queue
interface Queue {
  ids: Set<string>;
  chain: Promise<void>;
  sweptAt: number;
}
const holder = globalThis as unknown as { __ctCartPrint?: Queue };
const queue = (holder.__ctCartPrint ??= { ids: new Set(), chain: Promise.resolve(), sweptAt: 0 });

function enqueue(db: CtServiceClient, id: string): void {
  if (queue.ids.has(id)) return;
  queue.ids.add(id);
  queue.chain = queue.chain
    .then(() => run(db, id))
    .catch((e: unknown) => console.warn("[ct] cart print", id, e))
    .finally(() => queue.ids.delete(id));
}

async function mark(db: CtServiceClient, id: string, patch: Record<string, unknown>): Promise<void> {
  const { error } = await db.from(CT_TABLES.carts).update(patch).eq("id", id);
  if (error) console.warn("[ct] cart print status", id, error.message);
}

/** A cart was just written: queue its files when they are ours to draw. */
export async function queueCartPrint(db: CtServiceClient, id: string, productId: string): Promise<void> {
  if (!serverPrintOn(productId)) return;
  await mark(db, id, { print_status: "pending", print_error: null });
  enqueue(db, id);
}

/** Drawings an app restart cut short start again (called when a cart comes in and when the team opens the list). */
export async function sweepCartPrints(): Promise<void> {
  if (Date.now() - queue.sweptAt < SWEEP_EVERY_MS) return;
  queue.sweptAt = Date.now();
  const db = ctServiceClient();
  if (!db) return;
  const { data } = await db
    .from(CT_TABLES.carts)
    .select("id, product_id")
    .eq("print_status", "pending")
    .gte("created_at", new Date(Date.now() - SWEEP_DAYS * 86_400_000).toISOString())
    .limit(100)
    .returns<Array<{ id: string; product_id: string }>>();
  for (const c of data ?? []) if (serverPrintOn(c.product_id)) enqueue(db, c.id);
}

async function run(db: CtServiceClient, id: string): Promise<void> {
  const { data: cart, error } = await db.from(CT_TABLES.carts).select(ROW).eq("id", id).maybeSingle<Row>();
  if (error || !cart) throw new Error(error?.message ?? "Không còn giỏ này");
  let reason = "";
  for (let attempt = 0; attempt < TRIES; attempt++) {
    if (RETRY_MS[attempt]) await new Promise((r) => setTimeout(r, RETRY_MS[attempt]));
    try {
      const urls = await drawCart(db, cart);
      await mark(db, id, { print_urls: urls, print_status: "done", print_error: null });
      return;
    } catch (e) {
      reason = (e instanceof Error ? e.message : String(e)).slice(0, 500);
      console.warn(`[ct] cart print ${id} (try ${attempt + 1}/${TRIES}): ${reason}`);
    }
  }
  await mark(db, id, { print_status: "failed", print_error: reason });
}

// ---------------------------------------------------------------- drawing
function selectionsOf(cart: Row): CtSelection[] {
  const prop = (name: string) => cart.properties.find(([k]) => k === name)?.[1];
  const many = prop("_ct_selections");
  const one = prop("_ct_selection");
  if (!many && !one) throw new Error("Giỏ không lưu lựa chọn của khách");
  try {
    return many ? (JSON.parse(many) as CtSelection[]) : [JSON.parse(one!) as CtSelection];
  } catch {
    throw new Error("Lựa chọn của khách lưu bị cụt, không đọc được");
  }
}

async function templateOf(db: CtServiceClient, cart: Row): Promise<CtTemplate> {
  const [pid, v] = (cart.properties.find(([k]) => k === "_ct_template")?.[1] ?? "").split("@v");
  if (pid !== cart.product_id || !/^\d+$/.test(v ?? "")) throw new Error("Giỏ không ghi đúng phiên bản mẫu");
  const { data, error } = await db.from(CT_TABLES.templates).select("template").eq("product_id", pid).eq("version", Number(v)).maybeSingle<{ template: CtTemplate }>();
  if (error || !data) throw new Error(error?.message ?? `Không tìm thấy mẫu bản v${v}`);
  // Not proven in Node yet: refuse, never print something wrong.
  if (data.template.regions.some((r) => r.kind === "text")) throw new Error("Mẫu có layer chữ, máy chủ chưa dựng được");
  if (data.template.config.print) throw new Error("Mẫu có khuôn in, máy chủ chưa dựng được");
  return data.template;
}

/** The selection comes from a public request: only this product's own uploads may be fetched. */
function checkPhotos(selection: CtSelection, productId: string): void {
  for (const v of Object.values(selection)) {
    if (v.kind !== "photo" || !v.url) continue;
    if (!r2KeyOfUrl(v.url)?.includes(`-orders/${productId}/`)) throw new Error("Ảnh khách không nằm trong kho của sản phẩm");
  }
}

async function drawCart(db: CtServiceClient, cart: Row): Promise<string[]> {
  const template = await templateOf(db, cart);
  const urls: string[] = [];
  for (const [i, selection] of selectionsOf(cart).entries()) {
    const key = printKeyOf(cart.preview_urls[i] ?? "", cart.product_id);
    if (!key) throw new Error(`Thiết kế ${i + 1} không có ảnh xem trước`);
    checkPhotos(selection, cart.product_id);
    const png = await draw(template, selection);
    const info = readImageInfo(png);
    if (!info || info.width !== template.width || info.height !== template.height) throw new Error(`File in sai cỡ (${info?.width}×${info?.height})`);
    await r2Put(key, png, "image/png");
    urls.push(r2PublicUrl(key));
  }
  return urls;
}

async function draw(template: CtTemplate, selection: CtSelection): Promise<Buffer> {
  const dir = await mkdtemp(path.join(tmpdir(), "ct-print-"));
  try {
    const job = path.join(dir, "job.json");
    const out = path.join(dir, "print.png");
    await writeFile(job, JSON.stringify({ template, selection }));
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

/** POST carts/:id/print — «Tạo lại file in» (MCP remake_cart_print). Answers at once; the list shows when it is done. */
export async function remakeCartPrint(_s: CtSession, id: string): Promise<NextResponse> {
  const db = ctServiceClient();
  if (!db) return jsonError("SUPABASE_SERVICE_ROLE_KEY chưa được cấu hình", 501);
  const { data: cart, error } = await db.from(CT_TABLES.carts).select("id, product_id").eq("id", id).maybeSingle<{ id: string; product_id: string }>();
  if (error) return jsonError(error.message, 500);
  if (!cart) return jsonError("Không tìm thấy giỏ này", 404);
  if (!serverPrintOn(cart.product_id)) return jsonError("Sản phẩm này chưa bật tạo file in trên máy chủ", 409);
  await queueCartPrint(db, cart.id, cart.product_id);
  return NextResponse.json({ ok: true, print_status: "pending" }, { status: 202 });
}
