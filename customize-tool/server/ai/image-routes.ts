/**
 * Paid image APIs for the customer's AI photo (style-run.ts), added and mixed by env alone — no code for a new seller
 * whose API looks like OpenAI's (asked 2027-01-01). The company API (cpa) is always the last resort and is not listed
 * here; mockups, khuôn and bộ nhân vật never come through here.
 *
 *   CT_IMAGE_ROUTES=apimart            which routes, first choice first; empty = none (cpa draws everything)
 *   CT_IMAGE_ROTATE=first|spread       first (default): the next route only when the one before fails.
 *                                      spread: pictures shared between them; CT_IMAGE_ROUTES=apimart*3,openai = 3 : 1
 *
 * One route NAME (letters and digits) is described by CT_ROUTE_<NAME>_…
 *   KIND       openai (the /images/generations + /images/edits calls) · apimart (submit, then poll a task)
 *   BASE_URL   up to and with /v1
 *   KEYS       one key, or several separated by commas: used in turn, a refused / rate-limited one rests
 *   MODEL · QUALITY (medium)
 *   EDITS      openai kind only: form (default, OpenAI's own) · json (images: [{ image_url }], like cpa)
 *   DAILY      pictures a day at most, counted in Postgres (200) — money cannot run away
 *   TIMEOUT_S  one picture (90)
 * "apimart" and "openai" have their KIND and BASE_URL built in.
 *
 * Failing: a key refused or out of money rests 30 min, a rate-limited one 1 min; a route that fails 3 times in a row
 * rests 10 min. A picture gets at most PAID_MS on paid routes, then cpa draws it.
 */

import { finishDrawing, imageRefUris } from "../pack-images";
import { noteDraw } from "../photo-log";
import { ctServiceClient } from "../supabase";
import { drawApimart } from "./apimart";
import { drawOpenAi } from "./openai-images";

export interface ImageRoute {
  name: string;
  kind: "openai" | "apimart";
  baseUrl: string;
  keys: string[];
  model: string;
  quality: string;
  edits: "form" | "json";
  daily: number;
  timeoutMs: number;
  weight: number;
}

/** What a route's adapter is asked for. `images` are data URIs; `size` is "WxH", sides multiples of 16. */
export interface ImageAsk {
  prompt: string;
  images: string[];
  size: string;
  transparent: boolean;
}

export type ImageAdapter = (route: ImageRoute, key: string, ask: ImageAsk, deadline: number) => Promise<Buffer>;

/** An answer that is not a picture; `status` decides who rests. */
export class ImageRouteError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "ImageRouteError";
  }
}

const ADAPTERS: Record<ImageRoute["kind"], ImageAdapter> = {
  // Called through a function: these files import this one back.
  openai: (...a) => drawOpenAi(...a),
  apimart: (...a) => drawApimart(...a),
};
const BUILT_IN: Record<string, { kind: ImageRoute["kind"]; baseUrl: string }> = {
  apimart: { kind: "apimart", baseUrl: "https://api.apimart.ai/v1" },
  openai: { kind: "openai", baseUrl: "https://api.openai.com/v1" },
};
/** Pictures one request takes (OpenAI's own limit). */
const MAX_REFS = 16;
const PAID_MS = 150_000;
const MIN = 60_000;

const text = (name: string) => process.env[name]?.trim() ?? "";
function int(name: string, fallback: number): number {
  const v = Number(text(name));
  return text(name) && Number.isInteger(v) && v >= 0 ? v : fallback;
}

const told = new Set<string>();
function warnOnce(message: string): void {
  if (told.has(message)) return;
  told.add(message);
  console.warn(`[ct] image routes: ${message}`);
}

/** Route `name` as the env describes it; null (said once in the log) when something is missing. */
export function imageRoute(name: string, weight = 1): ImageRoute | null {
  const p = `CT_ROUTE_${name.toUpperCase()}_`;
  const known = BUILT_IN[name.toLowerCase()];
  const kind = (text(`${p}KIND`).toLowerCase() || known?.kind) as ImageRoute["kind"] | undefined;
  const baseUrl = (text(`${p}BASE_URL`) || known?.baseUrl || "").replace(/\/+$/, "");
  const keys = text(`${p}KEYS`).split(",").map((k) => k.trim()).filter(Boolean);
  const model = text(`${p}MODEL`);
  const missing = [!kind || !(kind in ADAPTERS) ? "KIND" : "", !baseUrl ? "BASE_URL" : "", !keys.length ? "KEYS" : "", !model ? "MODEL" : ""].filter(Boolean);
  if (!kind || missing.length) {
    warnOnce(`${name} skipped, missing ${missing.map((m) => p + m).join(", ")}`);
    return null;
  }
  return {
    name: name.toLowerCase(),
    kind,
    baseUrl,
    keys,
    model,
    quality: text(`${p}QUALITY`) || "medium",
    edits: text(`${p}EDITS`).toLowerCase() === "json" ? "json" : "form",
    daily: int(`${p}DAILY`, 200),
    timeoutMs: int(`${p}TIMEOUT_S`, 90) * 1000,
    weight,
  };
}

function imageRoutes(): ImageRoute[] {
  return text("CT_IMAGE_ROUTES")
    .split(",")
    .map((s) => /^\s*([a-z0-9]+)\s*(?:\*\s*(\d+))?\s*$/i.exec(s))
    .flatMap((m) => (m ? [imageRoute(m[1], Math.max(1, Number(m[2] ?? 1)))] : []))
    .filter((r): r is ImageRoute => r !== null);
}

// This process only: a restart forgets who was resting, and the first failures teach it again.
const restUntil = new Map<string, number>();
const fails = new Map<string, number>();
const turns = new Map<string, number>();
const awake = (id: string) => (restUntil.get(id) ?? 0) <= Date.now();
const keyId = (r: ImageRoute, key: string) => `${r.name}#${r.keys.indexOf(key) + 1}`;
function turn(id: string): number {
  const n = turns.get(id) ?? 0;
  turns.set(id, n + 1);
  return n;
}

/** The routes to try for one picture, in order (`peek`: only asking, nobody's turn is used). */
function order(routes: ImageRoute[], peek = false): ImageRoute[] {
  const up = routes.filter((r) => awake(r.name) && r.keys.some((k) => awake(keyId(r, k))));
  if (text("CT_IMAGE_ROTATE").toLowerCase() !== "spread" || up.length < 2) return up;
  const wheel = up.flatMap((r) => Array.from({ length: r.weight }, () => r));
  const first = wheel[(peek ? (turns.get("routes") ?? 0) : turn("routes")) % wheel.length];
  return [first, ...up.filter((r) => r !== first)];
}

/** Counts one picture of today for the route; false = the day's pictures are used up, or the count cannot be read. */
async function takeDaily(r: ImageRoute): Promise<boolean> {
  const db = ctServiceClient();
  if (!db || r.daily < 1) return false;
  const { data, error } = await db.rpc("ct_ai_usage_hit", { p_buckets: [`route:${r.name}`], p_limits: [r.daily] });
  if (error) console.error(`[ct] image route ${r.name}: daily count failed, skipped:`, error.message);
  else if (data !== true) console.warn(`[ct] image route ${r.name}: ${r.daily} pictures today, skipped`);
  return !error && data === true;
}

function blame(r: ImageRoute, key: string, e: unknown): void {
  const status = e instanceof ImageRouteError ? e.status : 0;
  if (status === 401 || status === 402 || status === 403) return void restUntil.set(keyId(r, key), Date.now() + 30 * MIN);
  if (status === 429) return void restUntil.set(keyId(r, key), Date.now() + MIN);
  // A picture or prompt it will not draw says nothing about the route.
  if (status === 400 || status === 413 || status === 422) return;
  const n = (fails.get(r.name) ?? 0) + 1;
  fails.set(r.name, n >= 3 ? 0 : n);
  if (n >= 3) restUntil.set(r.name, Date.now() + 10 * MIN);
}

/** Width × height of the asked ratio: sides are multiples of 16, ~1.58 M pixels (square: 1024, what the callers keep). */
export function routeSize(aspect: string): { size: string; ratio: number } {
  const [a, b] = aspect.split(":").map(Number);
  const ratio = a > 0 && b > 0 ? a / b : 1;
  if (ratio === 1) return { size: "1024x1024", ratio };
  // The model draws 1:3 … 3:1; a narrower picture is padded to its ratio afterwards.
  const r = Math.min(3, Math.max(1 / 3, ratio));
  const long = Math.floor(Math.sqrt(1_584_128 * Math.max(r, 1 / r)) / 16) * 16;
  const short = Math.ceil(long / Math.max(r, 1 / r) / 16) * 16;
  return { size: r > 1 ? `${long}x${short}` : `${short}x${long}`, ratio };
}

/** One picture on one route, with one key. Same answer as drawImage: PNG, exact ratio, a real cut-out when `transparent`. */
export async function drawOnRoute(r: ImageRoute, key: string, prompt: string, refs: string[], aspect: string, transparent: boolean, deadline = Date.now() + r.timeoutMs): Promise<{ data: Buffer; mime: string }> {
  const { size, ratio } = routeSize(aspect);
  const images = await imageRefUris(refs, transparent);
  const raw = await ADAPTERS[r.kind](r, key, { prompt, images, size, transparent }, deadline);
  // Sides in steps of 16 miss the ratio by a few pixels: those are cut off — padded, they were a white hairline on
  // the print (seen 2027-01-01). A cut-out is padded with nothing visible, and so is a ratio the model cannot draw.
  const [w, h] = size.split("x").map(Number);
  return finishDrawing(raw, ratio, !transparent && Math.abs(w / h / ratio - 1) < 0.03 ? "crop" : "pad", transparent);
}

/** The route the next picture would be tried on first; null = cpa. */
export function nextImageRoute(): { name: string; model: string } | null {
  return order(imageRoutes(), true)[0] ?? null;
}

/** One picture on the paid routes; null = none is on, awake and within its day: the caller draws on cpa. */
export async function drawOnRoutes(prompt: string, refs: string[], aspect: string, transparent: boolean): Promise<{ data: Buffer; mime: string } | null> {
  if (refs.length > MAX_REFS) return null;
  const end = Date.now() + PAID_MS;
  for (const r of order(imageRoutes())) {
    // Every awake key of the route once, in turn: a refused key does not cost the customer the fast route.
    const keys = r.keys.filter((k) => awake(keyId(r, k)));
    const from = turn(r.name);
    for (let i = 0; i < keys.length && Date.now() < end - 20_000; i++) {
      const key = keys[(from + i) % keys.length];
      if (!(await takeDaily(r))) break;
      const t = Date.now();
      try {
        const out = await noteDraw(r.name, r.model, () => drawOnRoute(r, key, prompt, refs, aspect, transparent, Math.min(end, t + r.timeoutMs)));
        fails.set(r.name, 0);
        console.log(`[ct] image route ${keyId(r, key)} ${r.model} ${r.quality}: ${((Date.now() - t) / 1000).toFixed(1)} s`);
        return out;
      } catch (e) {
        // A painted backdrop is the caller's to handle (drawn again on white), not a fault of the route.
        if (e instanceof Error && /nền trong suốt/.test(e.message)) throw e;
        blame(r, key, e);
        console.warn(`[ct] image route ${keyId(r, key)} failed after ${((Date.now() - t) / 1000).toFixed(1)} s: ${e instanceof Error ? e.message : String(e)}`);
        // Only a refused key is worth another key of the same route.
        if (!(e instanceof ImageRouteError && [401, 402, 403, 429].includes(e.status))) break;
      }
    }
  }
  return null;
}

/** What is wrong with the routes right now, for the health check; empty when none is on or all is fine. */
export function imageRouteAlerts(): string[] {
  return imageRoutes().flatMap((r) => {
    if (!awake(r.name)) return [`image route ${r.name} resting after failures`];
    const down = r.keys.filter((k) => !awake(keyId(r, k))).length;
    return down === r.keys.length ? [`image route ${r.name} refuses every key`] : [];
  });
}
