/**
 * APIMart — a paid, faster route to the same GPT Image 2.5 family, for the customer's AI photo only
 * (style-run.ts). Off unless CT_AI_STYLE_PROVIDER=apimart; mockups, khuôn and bộ nhân vật always stay on cpa.
 *
 * It bills real money per picture, so:
 *   - at most CT_APIMART_DAILY_LIMIT pictures a day, counted in Postgres (ct_ai_usage bucket "apimart"); past it, or
 *     when the count cannot be read, the picture is drawn on cpa
 *   - a task that was accepted is never posted again — it is waited for, then given up
 *   - no money left / key refused, or several failures in a row → the route rests for a while (cpa draws)
 *
 * Env: APIMART_API_KEY · CT_APIMART_MODEL (gpt-image-2.5-sunburst: same price as -flare,
 *      which drew the people and things of the style reference into the customer's picture, 2027-01-01) · CT_APIMART_QUALITY (medium)
 *      · CT_APIMART_DAILY_LIMIT (200) · CT_APIMART_TIMEOUT_S (90)
 */

import { randomUUID } from "node:crypto";
import { finishDrawing, imageRefUris } from "../pack-images";
import { ctServiceClient } from "../supabase";

const BASE = "https://api.apimart.ai/v1";
/** Pictures one request takes. */
export const APIMART_MAX_REFS = 16;
const REST_MS = 10 * 60_000;
const FAILS_BEFORE_REST = 3;
const LOW_BALANCE_USD = 2;
const BALANCE_EVERY_MS = 30 * 60_000;

let restUntil = 0;
let fails = 0;
let balanceAt = 0;
let balance: number | null = null;

function envInt(name: string, fallback: number): number {
  const v = Number(process.env[name]);
  return Number.isInteger(v) && v >= 0 && process.env[name]?.trim() ? v : fallback;
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function apimartOn(): boolean {
  return process.env.CT_AI_STYLE_PROVIDER?.trim().toLowerCase() === "apimart" && Boolean(process.env.APIMART_API_KEY);
}

/** The route is on, awake, and today's paid pictures are not used up (counts one). */
export async function takeApimart(): Promise<boolean> {
  if (!apimartOn() || Date.now() < restUntil) return false;
  const limit = envInt("CT_APIMART_DAILY_LIMIT", 200);
  const db = ctServiceClient();
  if (!db || limit < 1) return false;
  const { data, error } = await db.rpc("ct_ai_usage_hit", { p_buckets: ["apimart"], p_limits: [limit] });
  if (error) console.error("[ct] apimart: daily count failed, drawing on cpa:", error.message);
  else if (data !== true) console.warn(`[ct] apimart: ${limit} pictures today, drawing on cpa`);
  return !error && data === true;
}

/** What is wrong with the route right now, for the health check; empty when it is off or fine. No amounts: it is public. */
export function apimartAlerts(): string[] {
  if (!apimartOn()) return [];
  const out: string[] = [];
  if (Date.now() < restUntil) out.push("apimart resting after failures");
  if (balance !== null && balance < LOW_BALANCE_USD) out.push("apimart balance low");
  return out;
}

/** Width × height of the asked ratio: sides are multiples of 16, ~1.58 M pixels (square: 1024, what the callers keep). */
export function apimartSize(aspect: string): { size: string; ratio: number } {
  const [a, b] = aspect.split(":").map(Number);
  const ratio = a > 0 && b > 0 ? a / b : 1;
  if (ratio === 1) return { size: "1024x1024", ratio };
  // The model draws 1:3 … 3:1; a narrower picture is padded to its ratio afterwards.
  const r = Math.min(3, Math.max(1 / 3, ratio));
  const long = Math.floor(Math.sqrt(1_584_128 * Math.max(r, 1 / r)) / 16) * 16;
  const short = Math.ceil(long / Math.max(r, 1 / r) / 16) * 16;
  return { size: r > 1 ? `${long}x${short}` : `${short}x${long}`, ratio };
}

interface Task {
  status?: string;
  error?: unknown;
  result?: { images?: Array<{ url?: string | string[] }> };
}

async function getJson(url: string, headers: Record<string, string>): Promise<{ status: number; json: { data?: unknown } | null }> {
  const r = await fetch(url, { headers, signal: AbortSignal.timeout(15_000) });
  return { status: r.status, json: (await r.json().catch(() => null)) as { data?: unknown } | null };
}

/** One picture. Same answer as drawImage (fit "pad"): PNG, exact ratio, a real cut-out when `transparent`. */
export async function drawApimart(prompt: string, refs: string[], aspect: string, transparent: boolean): Promise<{ data: Buffer; mime: string }> {
  const key = process.env.APIMART_API_KEY;
  if (!key) throw new Error("Chưa cấu hình APIMART_API_KEY");
  const headers = { Authorization: `Bearer ${key}`, "Content-Type": "application/json", "X-APIMart-Response-Version": "2026-07-27" };
  const deadline = Date.now() + envInt("CT_APIMART_TIMEOUT_S", 90) * 1000;
  const { size, ratio } = apimartSize(aspect);
  let raw: Buffer;
  try {
    const image_urls = await imageRefUris(refs, transparent);
    const res = await fetch(`${BASE}/images/generations`, {
      method: "POST",
      headers: { ...headers, "Idempotency-Key": randomUUID() },
      body: JSON.stringify({
        model: process.env.CT_APIMART_MODEL?.trim() || "gpt-image-2.5-sunburst",
        quality: process.env.CT_APIMART_QUALITY?.trim() || "medium",
        prompt,
        size,
        n: 1,
        output_format: "png",
        ...(transparent ? { background: "transparent" } : {}),
        ...(image_urls.length ? { image_urls } : {}),
      }),
      signal: AbortSignal.timeout(45_000),
    });
    const text = await res.text();
    if (res.status === 401 || res.status === 402 || res.status === 403) restUntil = Date.now() + REST_MS;
    let data: { id?: string } | Array<{ task_id?: string }> | undefined;
    try {
      data = (JSON.parse(text) as { data?: typeof data }).data;
    } catch {
      // not JSON: reported below
    }
    const id = Array.isArray(data) ? data[0]?.task_id : data?.id;
    if (!res.ok || !id) throw new Error(`apimart ${res.status}: ${text.slice(0, 300)}`);
    raw = await waitFor(id, headers, deadline);
    fails = 0;
  } catch (e) {
    if (++fails >= FAILS_BEFORE_REST) {
      restUntil = Date.now() + REST_MS;
      fails = 0;
    }
    throw e;
  }
  void checkBalance(headers);
  // Sides in steps of 16 miss the ratio by a few pixels: those are cut off — padded, they were a white hairline on
  // the print (seen 2027-01-01). A cut-out is padded with nothing visible, and
  // so is a ratio the model cannot draw.
  const [w, h] = size.split("x").map(Number);
  return finishDrawing(raw, ratio, !transparent && Math.abs(w / h / ratio - 1) < 0.03 ? "crop" : "pad", transparent);
}

async function waitFor(id: string, headers: Record<string, string>, deadline: number): Promise<Buffer> {
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 1000));
    // A poll that drops is only asked again: the task goes on (and is paid) either way.
    const got = await getJson(`${BASE}/tasks/${encodeURIComponent(id)}`, headers).catch(() => null);
    const task = got?.json?.data as Task | undefined;
    if (!task) continue;
    if (/fail|cancel|error/i.test(task.status ?? "")) throw new Error(`apimart task ${id}: ${JSON.stringify(task.error ?? task.status).slice(0, 300)}`);
    if (task.status !== "completed") continue;
    const u = task.result?.images?.[0]?.url;
    const url = Array.isArray(u) ? u[0] : u;
    if (!url) throw new Error(`apimart task ${id}: không có ảnh`);
    for (let i = 0; ; i++) {
      try {
        const r = await fetch(url, { signal: AbortSignal.timeout(30_000) });
        if (!r.ok) throw new Error(`tải ảnh ${r.status}`);
        return Buffer.from(await r.arrayBuffer());
      } catch (e) {
        if (i >= 2) throw new Error(`apimart task ${id}: ${errText(e)}`);
        await new Promise((r) => setTimeout(r, 1000));
      }
    }
  }
  throw new Error(`apimart task ${id}: quá giờ`);
}

async function checkBalance(headers: Record<string, string>): Promise<void> {
  if (Date.now() - balanceAt < BALANCE_EVERY_MS) return;
  balanceAt = Date.now();
  try {
    const { json } = await getJson(`${BASE}/user/balance`, headers);
    const box = { ...json, ...((json?.data as object | undefined) ?? {}) } as { remain_balance?: unknown };
    const v = Number(box.remain_balance);
    if (box.remain_balance === undefined || !Number.isFinite(v)) return;
    balance = v;
    if (v < LOW_BALANCE_USD) console.warn(`[ct] apimart balance low: ${v} USD`);
  } catch (e) {
    console.warn("[ct] apimart balance:", errText(e));
  }
}
