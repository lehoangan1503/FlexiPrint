/**
 * How long each customer picture took (asked 2027-01-02, migration 056): one ct_photo_log row per AI drawing asked from
 * a store, with every attempt on every image API. Two readers:
 *
 *   - GET photo-log?from=&to=&site=&status=&limit= — the dashboard's «Thời gian vẽ ảnh» and the MCP list_photo_times
 *   - expectedSeconds(): what the wait usually is on the route drawing now, for the store's progress bar
 *     (CtPhotoTask.expect) — a 20 s API must not be shown a 90 s bar
 *
 * The drawing code says what it does through noteDraw(), found by AsyncLocalStorage: nothing is passed down the chain,
 * and outside a customer's picture (editor, tests) it only runs the call. A log that cannot be written never costs the
 * customer the picture.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { NextResponse } from "next/server";
import { CT_TABLES } from "../config";
import type { CtPhotoDraw, CtPhotoLogList, CtPhotoLogRow, CtPhotoRouteStat } from "../types";
import { ctServiceClient, type CtServiceClient, type CtSession } from "./supabase";

/** Seconds from the upload to the finished picture before anything was measured (51 s and 20 s measured 2027-01-01). */
const FIRST_GUESS = { cpa: 55, paid: 24 };
/** Rows a guess needs, how many it reads, how old they may be, how long it is kept. */
const LEARN = { min: 3, rows: 300, days: 14, keepMs: 5 * 60_000 };
/** A row still "running" after this was lost to a restart. */
const LOST_MS = 15 * 60_000;

interface Running {
  startedAt: number;
  draws: CtPhotoDraw[];
  onExpect: (seconds: number) => void;
}
const current = new AsyncLocalStorage<Running>();

const clip = (e: unknown, n = 300) => (e instanceof Error ? e.message : String(e)).slice(0, n);
const routeKey = (route: string, model: string | null) => `${route}|${model ?? ""}`;
/** The value `share` of the way up the sorted list (0.5 = the median). */
function at(sorted: number[], share: number): number {
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))];
}

// ------------------------------------------------------------------------------------------------ how long it takes

let learned = new Map<string, number>();
let learnedAt = 0;

/** Reads the last pictures again when the guess is old. Not awaited by anyone: the customer gets the guess of now. */
function learn(): void {
  if (Date.now() - learnedAt < LEARN.keepMs) return;
  learnedAt = Date.now();
  const db = ctServiceClient();
  if (!db) return;
  void (async () => {
    const { data, error } = await db
      .from(CT_TABLES.photoLog)
      .select("route, model, draws, total_ms")
      .eq("status", "done")
      .eq("cached", false)
      .gte("created_at", new Date(Date.now() - LEARN.days * 86_400_000).toISOString())
      .order("created_at", { ascending: false })
      .limit(LEARN.rows)
      .returns<Array<Pick<CtPhotoLogRow, "route" | "model" | "draws" | "total_ms">>>();
    if (error) return console.warn("[ct] photo log: cannot learn the wait:", error.message);
    const times = new Map<string, number[]>();
    for (const r of data ?? []) {
      // One clean attempt: a picture that changed route on the way says nothing about either.
      if (!r.route || !r.total_ms || r.draws.length !== 1) continue;
      const k = routeKey(r.route, r.model);
      times.set(k, [...(times.get(k) ?? []), r.total_ms / 1000]);
    }
    const next = new Map<string, number>();
    // A little over the median: a bar that waits at the top looks better than one that jumps.
    for (const [k, list] of times) if (list.length >= LEARN.min) next.set(k, Math.round(at(list.sort((a, b) => a - b), 0.6)));
    learned = next;
  })().catch((e: unknown) => console.warn("[ct] photo log: cannot learn the wait:", clip(e)));
}

/** Seconds from upload to finished picture when `route` draws it at once. */
export function expectedSeconds(route: string, model: string | null): number {
  learn();
  return learned.get(routeKey(route, model)) ?? (route === "cpa" ? FIRST_GUESS.cpa : FIRST_GUESS.paid);
}

// ------------------------------------------------------------------------------------------------ one picture

/** One attempt on one image API: timed for the picture being drawn now; the bar is told when the wait got longer. */
export async function noteDraw<T>(route: string, model: string, run: () => Promise<T>): Promise<T> {
  const log = current.getStore();
  if (!log) return run();
  const t = Date.now();
  // The first attempt starts at once; a later one only after what was lost on those before.
  log.onExpect(Math.round((log.draws.length ? (t - log.startedAt) / 1000 : 0) + expectedSeconds(route, model)));
  try {
    const out = await run();
    log.draws.push({ route, model, ms: Date.now() - t, ok: true });
    return out;
  } catch (e) {
    log.draws.push({ route, model, ms: Date.now() - t, ok: false, error: clip(e, 200) });
    throw e;
  }
}

export interface PhotoLogStart {
  id: string;
  origin: string | null;
  productId: string;
  styleId: string;
  styleName: string;
  photos: number;
  cached: boolean;
}

export interface PhotoLog {
  /** Runs the drawing with its attempts noted here. */
  run: <T>(draw: () => Promise<T>) => Promise<T>;
  done: (photoUrl: string | null) => void;
  failed: (error: unknown) => void;
}

function hostOf(origin: string | null): string | null {
  try {
    return origin ? new URL(origin).hostname.replace(/^www\./, "").slice(0, 200) : null;
  } catch {
    return null;
  }
}

/** The row of one picture, from the moment it is asked for. `onExpect`: the whole wait in seconds, whenever it changes. */
export function startPhotoLog(db: CtServiceClient, start: PhotoLogStart, onExpect: (seconds: number) => void = () => undefined): PhotoLog {
  const log: Running = { startedAt: Date.now(), draws: [], onExpect };
  const write = async (what: string, ask: () => PromiseLike<{ error: { message: string } | null }>) => {
    try {
      const { error } = await ask();
      if (error) console.warn(`[ct] photo log ${what} ${start.id}: ${error.message}`);
    } catch (e) {
      console.warn(`[ct] photo log ${what} ${start.id}: ${clip(e)}`);
    }
  };
  const first = write("start", () =>
    db.from(CT_TABLES.photoLog).insert({
      id: start.id,
      created_at: new Date(log.startedAt).toISOString(),
      site: hostOf(start.origin),
      product_id: start.productId,
      style_id: start.styleId,
      style_name: start.styleName.slice(0, 200),
      photos: start.photos,
      cached: start.cached,
    }),
  );
  const end = (patch: { status: "done" | "failed"; photo_url?: string | null; error?: string }) => {
    const won = log.draws.findLast((d) => d.ok) ?? log.draws.at(-1);
    const row = {
      ...patch,
      route: won?.route ?? null,
      model: won?.model ?? null,
      draws: log.draws,
      draw_ms: log.draws.reduce((n, d) => n + d.ms, 0),
      total_ms: Date.now() - log.startedAt,
    };
    void first.then(() => write("end", () => db.from(CT_TABLES.photoLog).update(row).eq("id", start.id)));
  };
  return {
    run: (draw) => current.run(log, draw),
    done: (photoUrl) => end({ status: "done", photo_url: photoUrl }),
    failed: (error) => end({ status: "failed", error: clip(error) }),
  };
}

// ------------------------------------------------------------------------------------------------ the team reads it

export interface PhotoLogQuery {
  from: string | null;
  to: string | null;
  site: string | null;
  status: string | null;
  limit?: number;
}

const iso = (v: string | null) => (v && Number.isFinite(Date.parse(v)) ? new Date(v).toISOString() : null);

function statsOf(rows: CtPhotoLogRow[]): CtPhotoRouteStat[] {
  const by = new Map<string, CtPhotoLogRow[]>();
  for (const r of rows) if (r.status === "done" && !r.cached && r.route && r.total_ms !== null) by.set(routeKey(r.route, r.model), [...(by.get(routeKey(r.route, r.model)) ?? []), r]);
  const tries = new Map<string, number>();
  for (const r of rows) for (const d of r.draws) if (!d.ok) tries.set(routeKey(d.route, d.model), (tries.get(routeKey(d.route, d.model)) ?? 0) + 1);
  return [...new Set([...by.keys(), ...tries.keys()])]
    .map((k) => {
      const list = (by.get(k) ?? []).map((r) => r.total_ms as number).sort((a, b) => a - b);
      const [route, model] = k.split("|");
      return { route, model, pictures: list.length, median_ms: list.length ? at(list, 0.5) : null, p90_ms: list.length ? at(list, 0.9) : null, max_ms: list.at(-1) ?? null, failed_tries: tries.get(k) ?? 0 };
    })
    .sort((a, b) => b.pictures - a.pictures);
}

/** GET photo-log — newest first, with the product's name; the figures count every row read, before the status filter. */
export async function listPhotoLog(s: CtSession, q: PhotoLogQuery): Promise<NextResponse> {
  const limit = Math.min(Math.max(q.limit ?? 500, 1), 1000);
  let sel = s.supabase.from(CT_TABLES.photoLog).select("*").order("created_at", { ascending: false }).limit(limit);
  const from = iso(q.from);
  const to = iso(q.to);
  if (from) sel = sel.gte("created_at", from);
  if (to) sel = sel.lte("created_at", to);
  if (q.site) sel = sel.eq("site", q.site);
  const { data, error } = await sel.returns<Array<Omit<CtPhotoLogRow, "product_name" | "sku">>>();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  const ids = [...new Set((data ?? []).map((r) => r.product_id))];
  const names = new Map<string, { name: string; sku: string | null }>();
  // In slices: a long list of ids does not fit one address.
  for (let i = 0; i < ids.length; i += 100) {
    const { data: products } = await s.supabase.from(CT_TABLES.products).select("id, name, sku").in("id", ids.slice(i, i + 100)).returns<Array<{ id: string; name: string; sku: string | null }>>();
    for (const p of products ?? []) names.set(p.id, p);
  }
  const rows: CtPhotoLogRow[] = (data ?? []).map((r) => ({
    ...r,
    status: r.status === "running" && Date.now() - Date.parse(r.created_at) > LOST_MS ? "lost" : r.status,
    product_name: names.get(r.product_id)?.name ?? null,
    sku: names.get(r.product_id)?.sku ?? null,
  }));
  const out: CtPhotoLogList = { rows: q.status ? rows.filter((r) => r.status === q.status) : rows, stats: statsOf(rows), capped: rows.length >= limit };
  return NextResponse.json(out);
}
