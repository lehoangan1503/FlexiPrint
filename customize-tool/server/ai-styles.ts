/**
 * The global AI photo-style library (ct_ai_styles, migrations/003) and the
 * guards around running it for anonymous storefront visitors.
 *
 * Library rules: every signed-in user reads all styles and creates their own;
 * the owner edits / deletes theirs; admins (tool admin or superadmin, same
 * tiers as src/lib/auth/roles.ts) edit all. RLS enforces the same rules — the
 * checks here only turn them into readable errors.
 *
 * Abuse guards for the public photo endpoint (every call bills the image API):
 *   - the client sends only file + region + style ref; prompt, model and
 *     params are loaded here from the DB (never from the request, never
 *     published to the storefront)
 *   - the ref must be offered by that zone in the latest published template
 *   - durable per-day caps per IP and in total (ct_ai_usage_hit), env
 *     CT_AI_DAILY_LIMIT (default 300) and CT_AI_IP_DAILY_LIMIT (default 12)
 *   - optional Origin allowlist CT_ALLOWED_ORIGINS (public-guard.ts) — blocks
 *     other websites embedding the endpoint; curl can fake it, the caps can't be
 *   - identical requests are served from the result cache (server/ai/photo.ts)
 *     and don't count
 */

import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import sharp from "sharp";
import { CT_CONFIG, CT_TABLES } from "../config";
import { r2PublicUrl } from "./r2";
import type { CtAiStyle, CtAiStyleBody, CtAiStyleRef, CtPublicAiStyle } from "../types";
import { CT_AI_STYLE_MAX_REFS, CT_AI_STYLE_MODEL, CT_AI_STYLE_PROMPT_MAX, aiStyleAsksName, aiStyleTileUrl, normalizeAiStyleParams } from "../lib/ai-style-models";
import { aiStyleId, aiStyleRef } from "../lib/photo-styles";
import { ctServiceClient, type CtServiceClient, type CtSession } from "./supabase";
import { ctDownload, ctUpload } from "./storage";
import { processPhoto } from "./ai/photo";
import { imageRouteAlerts } from "./ai/image-routes";
import { strangerCalls } from "./public-guard";

type CtAiStyleRow = Omit<CtAiStyle, "owner" | "can_edit">;

const COLUMNS = "id,user_id,name,prompt,model,params,sort_order,created_at,updated_at";

function jsonError(message: string, status: number): NextResponse {
  return NextResponse.json({ error: message }, { status });
}

function missingMigration(message: string): string | null {
  return /ct_ai_styles|ct_ai_usage/.test(message) && /does not exist|schema cache|Could not find/i.test(message)
    ? `Thiếu migration: chạy customize-tool/migrations/003_ai_photo_styles.sql trên Supabase (${message})`
    : null;
}

function withDefaults(row: CtAiStyleRow): CtAiStyleRow {
  return { ...row, model: CT_AI_STYLE_MODEL, params: normalizeAiStyleParams(row.params) };
}

/** Tool admin (user_profiles.role) or superadmin (app_metadata.role). */
export async function isAdmin(s: CtSession): Promise<boolean> {
  if (s.user.app_metadata?.role === "admin") return true;
  const { data } = await s.supabase.from("user_profiles").select("role").eq("user_id", s.user.id).maybeSingle<{ role: string | null }>();
  return data?.role === "admin";
}

function validBody(body: CtAiStyleBody): string | null {
  const name = (body.name ?? "").trim();
  const prompt = (body.prompt ?? "").trim();
  if (!name || name.length > 80) return "Tên style 1–80 ký tự";
  if (!prompt || prompt.length > CT_AI_STYLE_PROMPT_MAX) return `Prompt 1–${CT_AI_STYLE_PROMPT_MAX} ký tự`;
  return null;
}

function cleanBody(body: CtAiStyleBody): CtAiStyleBody {
  return { name: body.name.trim(), prompt: body.prompt.trim(), model: CT_AI_STYLE_MODEL, params: normalizeAiStyleParams(body.params) };
}

// ---------------------------------------------------------------------------
// Editor CRUD
// ---------------------------------------------------------------------------

export async function listAiStyles(s: CtSession): Promise<NextResponse> {
  const { data, error } = await s.supabase
    .from(CT_TABLES.aiStyles)
    .select(COLUMNS)
    .order("sort_order", { ascending: true })
    .order("created_at", { ascending: true })
    .returns<CtAiStyleRow[]>();
  if (error) return jsonError(missingMigration(error.message) ?? error.message, 500);
  const rows = (data ?? []).map(withDefaults);
  const admin = await isAdmin(s);
  const ownerIds = [...new Set(rows.map((r) => r.user_id).filter((id): id is string => Boolean(id)))];
  const names = new Map<string, string>();
  if (ownerIds.length) {
    const { data: profiles } = await s.supabase
      .from("user_profiles")
      .select("user_id,nickname,email")
      .in("user_id", ownerIds)
      .returns<Array<{ user_id: string; nickname: string | null; email: string }>>();
    for (const p of profiles ?? []) names.set(p.user_id, p.nickname || p.email);
  }
  const styles: CtAiStyle[] = rows.map((r) => ({
    ...r,
    owner: `${r.user_id ? (r.user_id === s.user.id ? "Bạn" : names.get(r.user_id) ?? "Người dùng khác") : "Built-in"}${r.params.setId ? " · style riêng của 1 bộ ảnh khách" : ""}`,
    can_edit: admin || (r.user_id !== null && r.user_id === s.user.id),
  }));
  return NextResponse.json({ styles, admin });
}

export async function createAiStyle(s: CtSession, body: CtAiStyleBody): Promise<NextResponse> {
  const bad = validBody(body);
  if (bad) return jsonError(bad, 400);
  const { data, error } = await s.supabase
    .from(CT_TABLES.aiStyles)
    .insert({ ...cleanBody(body), user_id: s.user.id })
    .select(COLUMNS)
    .single<CtAiStyleRow>();
  if (error) return jsonError(missingMigration(error.message) ?? error.message, 500);
  const style: CtAiStyle = { ...withDefaults(data), owner: "Bạn", can_edit: true };
  return NextResponse.json({ style }, { status: 201 });
}

async function editable(s: CtSession, id: string): Promise<CtAiStyleRow | NextResponse> {
  const { data, error } = await s.supabase.from(CT_TABLES.aiStyles).select(COLUMNS).eq("id", id).maybeSingle<CtAiStyleRow>();
  if (error) return jsonError(missingMigration(error.message) ?? error.message, 500);
  if (!data) return jsonError("Style không tồn tại", 404);
  if (data.user_id !== s.user.id && !(await isAdmin(s))) return jsonError("Chỉ người tạo style hoặc admin mới được sửa / xoá", 403);
  return data;
}

export async function updateAiStyle(s: CtSession, id: string, body: CtAiStyleBody): Promise<NextResponse> {
  const bad = validBody(body);
  if (bad) return jsonError(bad, 400);
  const row = await editable(s, id);
  if (row instanceof NextResponse) return row;
  const { data, error } = await s.supabase.from(CT_TABLES.aiStyles).update(cleanBody(body)).eq("id", id).select(COLUMNS).maybeSingle<CtAiStyleRow>();
  if (error) return jsonError(error.message, 500);
  if (!data) return jsonError("Không có quyền sửa style này", 403);
  // The templates on the CDN carry whether a style asks the name: written again (server/template-cdn.ts).
  void import("./template-cdn").then((m) => m.syncAllTemplateCdnLater());
  const style: CtAiStyle = { ...withDefaults(data), owner: data.user_id === s.user.id ? "Bạn" : data.user_id ? "Người dùng khác" : "Built-in", can_edit: true };
  return NextResponse.json({ style });
}

export async function deleteAiStyle(s: CtSession, id: string): Promise<NextResponse> {
  const row = await editable(s, id);
  if (row instanceof NextResponse) return row;
  const { error, count } = await s.supabase.from(CT_TABLES.aiStyles).delete({ count: "exact" }).eq("id", id);
  if (error) return jsonError(error.message, 500);
  if (!count) return jsonError("Không có quyền xoá style này", 403);
  return new NextResponse(null, { status: 204 });
}

// ---------------------------------------------------------------------------
// Resolving refs (server only)
// ---------------------------------------------------------------------------

type Reader = CtSession["supabase"] | CtServiceClient;

/** The full row for a ref — prompt and model included — for running it. */
export async function loadAiStyle(db: Reader, ref: CtAiStyleRef): Promise<CtAiStyle | null> {
  const { data } = await db.from(CT_TABLES.aiStyles).select(COLUMNS).eq("id", aiStyleId(ref)).maybeSingle<CtAiStyleRow>();
  return data ? { ...withDefaults(data), owner: "", can_edit: false } : null;
}

/** Names + demo pictures, for the published template. Unknown / deleted refs are dropped. */
export async function publicAiStyles(db: Reader, refs: CtAiStyleRef[]): Promise<CtPublicAiStyle[]> {
  const ids = [...new Set(refs.map(aiStyleId))];
  if (!ids.length) return [];
  const { data } = await db.from(CT_TABLES.aiStyles).select("id,name,prompt,params").in("id", ids).returns<Array<Pick<CtAiStyleRow, "id" | "name" | "prompt" | "params">>>();
  return (data ?? []).map((r) => {
    // The tile picture: the uploaded thumbnail, else the demo (the storefront reads it as demoUrl).
    const p = normalizeAiStyleParams(r.params);
    const demoUrl = aiStyleTileUrl(p);
    return { ref: aiStyleRef(r.id), name: r.name, ...(demoUrl ? { demoUrl } : {}), ...(aiStyleAsksName(p, r.prompt) ? { askName: true } : {}) };
  });
}

// ---------------------------------------------------------------------------
// Demo pictures (asked 2026-10-15: the editor and the customer pick a style by its picture)
// ---------------------------------------------------------------------------

/** The stock sample every demo is made from unless the editor uploads their own (a pet photo, made once with
 * GPT Image 2.5 — scripts in .scratch-e2e, 2026-10-15). On this instance's own domain: it was hard-coded to the VPS
 * (flexiprint.next.lc), which is gone, so "Tạo ảnh demo" on flexi2 failed with "fetch failed" (2026-11-11).
 * This instance's /files/ like every stored url (the store gets it on the custom domain, router.ts). */
export const AI_STYLE_SAMPLE_URL = r2PublicUrl("shared/customize-tool/ai-styles/sample-pet.jpg");

/** POST ai-styles/refs [files] — store style reference pictures (≤ 4 per style, saved later in params.refUrls) → { urls }. */
export async function uploadAiStyleRefs(s: CtSession, form: FormData | null): Promise<NextResponse> {
  const files = (form?.getAll("file") ?? []).filter((f): f is File => f instanceof Blob && f.size > 0).slice(0, CT_AI_STYLE_MAX_REFS);
  if (!files.length) return jsonError("Chưa có ảnh", 400);
  const urls: string[] = [];
  try {
    for (const file of files) {
      if (file.size > 12 * 1024 * 1024) return jsonError("Ảnh tham chiếu tối đa 12 MB", 400);
      // ~1600 px like a customer photo; PNG keeps transparency.
      const data = await sharp(Buffer.from(await file.arrayBuffer())).rotate().resize(1600, 1600, { fit: "inside", withoutEnlargement: true }).png().toBuffer();
      urls.push(await ctUpload(`${s.user.id}/${CT_CONFIG.storagePrefix}/ai-styles/refs/${crypto.randomUUID()}.png`, data, "image/png"));
    }
  } catch (e) {
    return jsonError(e instanceof Error ? e.message : "Không đọc được ảnh", 400);
  }
  return NextResponse.json({ urls });
}

/** POST ai-styles/:id/demo [file sample] — run the style on the sample photo, store the result as params.demoUrl. */
export async function makeAiStyleDemo(s: CtSession, id: string, form: FormData | null): Promise<NextResponse> {
  const row = await editable(s, id);
  if (row instanceof NextResponse) return row;
  let sample: { data: Buffer; mime: string } | null = null;
  // No new upload → redo the demo on the sample shown in the dialog (the editor's last own photo), else the stock pet.
  const lastSource = normalizeAiStyleParams(row.params).demoSourceUrl;
  let sourceUrl = lastSource || AI_STYLE_SAMPLE_URL;
  const file = form?.get("sample");
  try {
    if (file instanceof Blob && file.size > 0) {
      if (file.size > 12 * 1024 * 1024) return jsonError("Ảnh mẫu tối đa 12 MB", 400);
      const raw = Buffer.from(await file.arrayBuffer());
      // ~1600 px like a storefront upload.
      const data = await sharp(raw).rotate().resize(1600, 1600, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 90 }).toBuffer();
      sample = { data, mime: "image/jpeg" };
      sourceUrl = await ctUpload(`${s.user.id}/${CT_CONFIG.storagePrefix}/ai-styles/${id}/sample-${crypto.randomUUID()}.jpg`, data, "image/jpeg");
    } else {
      if (lastSource) sample = await ctDownload(lastSource).catch(() => null);
      if (!sample) {
        sourceUrl = AI_STYLE_SAMPLE_URL;
        sample = await ctDownload(sourceUrl);
      }
    }
  } catch (e) {
    return jsonError(e instanceof Error ? e.message : "Không đọc được ảnh mẫu", 400);
  }
  const style: CtAiStyle = { ...withDefaults(row), owner: "", can_edit: true };
  let demoUrl: string;
  try {
    const out = await processPhoto({ image: sample, style: aiStyleRef(id), cutout: true, aiStyle: style });
    const png = await sharp(out.image.data).png().toBuffer();
    demoUrl = await ctUpload(`${s.user.id}/${CT_CONFIG.storagePrefix}/ai-styles/${id}/demo-${crypto.randomUUID()}.png`, png, "image/png");
  } catch (e) {
    return jsonError(e instanceof Error ? e.message : "Không tạo được ảnh demo", 502);
  }
  const params = { ...normalizeAiStyleParams(row.params), demoUrl, demoSourceUrl: sourceUrl };
  const { data, error } = await s.supabase.from(CT_TABLES.aiStyles).update({ params }).eq("id", id).select(COLUMNS).maybeSingle<CtAiStyleRow>();
  if (error) return jsonError(error.message, 500);
  if (!data) return jsonError("Không có quyền sửa style này", 403);
  return NextResponse.json({ style: { ...withDefaults(data), owner: data.user_id === s.user.id ? "Bạn" : data.user_id ? "Người dùng khác" : "Built-in", can_edit: true } satisfies CtAiStyle });
}

// ---------------------------------------------------------------------------
// Abuse guards
// ---------------------------------------------------------------------------

function envInt(name: string, fallback: number): number {
  const v = Number(process.env[name]);
  return Number.isInteger(v) && v > 0 ? v : fallback;
}

export type AiQuota = "ok" | "ip" | "total" | "unavailable";

const ipBucketOf = (ip: string) => `ip:${createHash("sha256").update(ip).digest("hex").slice(0, 32)}`;

/** How many AI drawings `ip` has left today (the per-customer cap only); null = cannot tell. Counts nothing. */
export async function aiQuotaLeft(ip: string): Promise<{ limit: number; left: number } | null> {
  const db = ctServiceClient();
  if (!db) return null;
  const limit = envInt("CT_AI_IP_DAILY_LIMIT", 12);
  const { data, error } = await db
    .from("ct_ai_usage")
    .select("count")
    .eq("day", new Date().toISOString().slice(0, 10))
    .eq("bucket", ipBucketOf(ip))
    .maybeSingle<{ count: number }>();
  if (error) return null;
  return { limit, left: Math.max(0, limit - (data?.count ?? 0)) };
}

/**
 * Count one AI call for `ip`. Durable across serverless instances (Postgres).
 * "unavailable" = migration 003 missing or no service key → refuse rather than
 * run uncapped.
 */
export async function takeAiQuota(ip: string): Promise<AiQuota> {
  const db = ctServiceClient();
  if (!db) return "unavailable";
  const total = envInt("CT_AI_DAILY_LIMIT", 300);
  const perIp = envInt("CT_AI_IP_DAILY_LIMIT", 12);
  const ipBucket = ipBucketOf(ip);
  const { data, error } = await db.rpc("ct_ai_usage_hit", { p_buckets: [ipBucket, "all"], p_limits: [perIp, total] });
  if (error) {
    console.error("[ct] ct_ai_usage_hit failed", error.message);
    return "unavailable";
  }
  if (data === true) return "ok";
  // Which one tripped? One cheap read to give the right message.
  const { data: row } = await db
    .from("ct_ai_usage")
    .select("count")
    .eq("day", new Date().toISOString().slice(0, 10))
    .eq("bucket", "all")
    .maybeSingle<{ count: number }>();
  return (row?.count ?? 0) >= total ? "total" : "ip";
}

/**
 * What looks wrong with the customers' AI photos right now, for the health check (public/prints-health, asked by the
 * team's alarm every 10 minutes): most of the day's drawings gone, calls from pages that are not ours, a paid image
 * route resting or refusing its keys. No counts of ours: the answer is public.
 */
export async function aiAlerts(): Promise<string[]> {
  const out = imageRouteAlerts();
  if (strangerCalls() >= 20) out.push("calls from pages that are not ours");
  const { data } = (await ctServiceClient()
    ?.from("ct_ai_usage")
    .select("count")
    .eq("day", new Date().toISOString().slice(0, 10))
    .eq("bucket", "all")
    .maybeSingle<{ count: number }>()) ?? { data: null };
  if ((data?.count ?? 0) >= envInt("CT_AI_DAILY_LIMIT", 300) * 0.6) out.push("most of today's AI drawings are used");
  return out;
}

/**
 * Undo one takeAiQuota of `ip` (per-customer and total) — the drawing it paid for failed, the customer got nothing
 * (migration 043, 2026-11-27). Never throws: a refund that cannot be written only logs.
 */
export async function refundAiQuota(ip: string): Promise<void> {
  const db = ctServiceClient();
  if (!db) return;
  const { error } = await db.rpc("ct_ai_usage_refund", { p_buckets: [ipBucketOf(ip), "all"] });
  if (error) console.error("[ct] ct_ai_usage_refund failed", error.message);
}

/**
 * A failure worth one more try: the request never got a real answer (timeout, dropped / refused connection, a
 * service down, a 502/503/504/524 from a proxy). A model refusal or a bad photo fails the same way again: not retried.
 */
export function isTransientAiError(e: unknown): boolean {
  if (!(e instanceof Error)) return false;
  const code = (e.cause as { code?: string } | undefined)?.code ?? (e as { code?: string }).code ?? "";
  const text = `${e.name} ${code} ${e.message}`;
  return /TimeoutError|AbortError|timed? ?out|aborted|fetch failed|socket hang up|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|EAI_AGAIN|ENOTFOUND|EHOSTUNREACH|UND_ERR|không phản hồi|\b(502|503|504|524)\b/i.test(text);
}

/** `run` once more after a short pause when it failed with a transient error (isTransientAiError). */
export async function withOneRetry<T>(label: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    if (!isTransientAiError(e)) throw e;
    console.warn(`[ct] ${label}: ${e instanceof Error ? e.message : String(e)} — trying once more`);
    await new Promise((r) => setTimeout(r, 3000));
    return run();
  }
}
