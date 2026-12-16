/**
 * "Chạy ads" → GetIt (asked 2026-12-15): every product of one store (GETIT_STORE, default caridora) picked for ads gets
 * a card in GetIt's folder POD > Caridora (GETIT_TAG_ID): its name + its main picture (the list card's picture = picture
 * 1 of its Shopify order). Later edits update the same card; taking a product out of ads leaves its card.
 *
 *   the card is found by its url = this product's editor page (<site>/products/<id>), so nothing is stored here
 *   the picture is uploaded under the file name "<asset id>.<ext>" — a different name on the card = a new picture
 *
 * Runs after updateProduct (ads pick, mockup order / picks, name) and after a deploy, POST cron/getit (hourly, catches
 * new mockups) and the MCP tool sync_ads_to_getit. Env: GETIT_URL, GETIT_API_TOKEN, GETIT_TAG_ID, GETIT_STORE.
 */

import { after, NextResponse } from "next/server";
import { CT_TABLES } from "../config";
import type { CtAsset, CtProduct } from "../types";
import { normalizeProductConfig } from "../lib/design";
import { defaultDeployMedia, effectivePicks } from "../lib/deploy-media";
import { readOwnFile } from "./own-file";
import { siteUrl } from "./site-url";
import { ctServiceClient, type CtServiceClient, type CtSession } from "./supabase";

type Db = CtSession["supabase"] | CtServiceClient;

interface GetitCard {
  _id: string;
  title: string;
  url: string | null;
  media: Array<{ src: string; name?: string }>;
}

export interface GetitSyncResult {
  product_id: string;
  name: string;
  action: "created" | "updated" | "unchanged" | "skipped";
  why?: string;
}

function conf(): { base: string; token: string; tagId: string; store: string } | null {
  const base = (process.env.GETIT_URL ?? "").replace(/\/$/, "");
  const token = process.env.GETIT_API_TOKEN ?? "";
  const tagId = process.env.GETIT_TAG_ID ?? "";
  if (!base || !token || !tagId) return null;
  return { base, token, tagId, store: process.env.GETIT_STORE || "caridora" };
}

export function getitConfigured(): boolean {
  return conf() !== null;
}

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const c = conf()!;
  // A hung call stopped the first full run at 116 of 144 (2026-12-15): every call has a time limit.
  const res = await fetch(c.base + path, { ...init, signal: AbortSignal.timeout(90_000), headers: { Authorization: `Bearer ${c.token}`, ...(init.headers ?? {}) } });
  const body = (await res.json().catch(() => ({}))) as T & { ok?: boolean; error?: string };
  if (!res.ok || body.ok === false) throw new Error(`GetIt ${init.method ?? "GET"} ${path.split("?")[0]} → ${res.status} ${body.error ?? ""}`.trim());
  return body;
}

const cardUrl = (productId: string): string => `${siteUrl()}/products/${productId}`;

/** The product's main picture as on the list card: picture 1 of its picked mockups, else its main version. */
async function mainPicture(db: Db, p: CtProduct): Promise<{ id: string; url: string } | null> {
  const { data: mocks } = await db.from(CT_TABLES.assets).select("id, name, url").eq("product_id", p.id).eq("role", "mockup").order("created_at").returns<Array<Pick<CtAsset, "id" | "name" | "url">>>();
  if (mocks?.length) {
    const on = defaultDeployMedia(mocks, effectivePicks(mocks, normalizeProductConfig(p.config), p.shopify?.media));
    const m = mocks.find((x) => x.id === on[0]) ?? mocks[0];
    return { id: m.id, url: m.url };
  }
  if (p.main_asset_id && p.thumbnail_url) return { id: p.main_asset_id, url: p.thumbnail_url };
  return null;
}

async function pictureBlob(url: string): Promise<{ blob: Blob; ext: string }> {
  let buf = await Promise.race([readOwnFile(url).catch(() => undefined), new Promise<undefined>((ok) => setTimeout(() => ok(undefined), 60_000))]);
  let mime = "";
  if (!buf) {
    const res = await fetch(url, { signal: AbortSignal.timeout(90_000) });
    if (!res.ok) throw new Error(`Không tải được ảnh (${res.status})`);
    mime = res.headers.get("content-type")?.split(";")[0] ?? "";
    buf = Buffer.from(await res.arrayBuffer());
  }
  const ext = (url.split("?")[0].match(/\.(png|jpe?g|webp|gif)$/i)?.[1] ?? (mime.split("/")[1] || "png")).toLowerCase();
  return { blob: new Blob([new Uint8Array(buf)], { type: mime || `image/${ext === "jpg" ? "jpeg" : ext}` }), ext };
}

async function findCard(productId: string): Promise<GetitCard | null> {
  const url = cardUrl(productId);
  // Search ALL cards, not only GETIT_TAG_ID: users file cards into subfolders (Caridora > Đã chạy ads), and a
  // folder-only search made a second card in Caridora for each moved one (34 duplicates, 2026-12-16).
  const j = await api<{ items: GetitCard[] }>(`/api/objects?tag=_all&q=${encodeURIComponent(productId)}&limit=20`);
  return j.items.find((o) => o.url === url) ?? null;
}

/** One product → its GetIt card (create / update). Products of another store, not in ads or with no picture are skipped. */
export async function syncProductToGetit(db: Db, productId: string): Promise<GetitSyncResult> {
  const c = conf();
  const { data: p } = await db.from(CT_TABLES.products).select("*").eq("id", productId).maybeSingle<CtProduct>();
  const name = p?.name ?? "";
  const skip = (why: string): GetitSyncResult => ({ product_id: productId, name, action: "skipped", why });
  if (!c) return skip("GetIt chưa cấu hình trên server");
  if (!p) return skip("không thấy sản phẩm");
  if ((p.store_id ?? "") !== c.store) return skip(`không thuộc store ${c.store}`);
  if (!normalizeProductConfig(p.config).adsPick) return skip("không nằm trong Chạy ads");
  const pic = await mainPicture(db, p);
  if (!pic) return skip("chưa có ảnh");

  const card = await findCard(p.id);
  if (!card) {
    const created = await api<{ object: GetitCard }>("/api/objects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: cardUrl(p.id), title: p.name, tags: [c.tagId] }),
    });
    try {
      await addPicture(created.object._id, pic);
    } catch (e) {
      await api(`/api/objects/${created.object._id}`, { method: "DELETE" }).catch(() => {});
      throw e;
    }
    return { product_id: p.id, name, action: "created" };
  }
  let changed = false;
  if (card.title !== p.name) {
    await api(`/api/objects/${card._id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: p.name }) });
    changed = true;
  }
  const have = card.media[0]?.name ?? "";
  if (!have.startsWith(`${pic.id}.`) || card.media.length !== 1) {
    // New picture first, then the old ones out (a card holds at most 7).
    for (const m of card.media) await api(`/api/objects/${card._id}/media?src=${encodeURIComponent(m.src)}`, { method: "DELETE" });
    await addPicture(card._id, pic);
    changed = true;
  }
  return { product_id: p.id, name, action: changed ? "updated" : "unchanged" };
}

async function addPicture(cardId: string, pic: { id: string; url: string }): Promise<void> {
  const { blob, ext } = await pictureBlob(pic.url);
  const fd = new FormData();
  fd.append("files", blob, `${pic.id}.${ext}`);
  await api(`/api/objects/${cardId}/media`, { method: "POST", body: fd });
}

/** Every product in "Chạy ads" of the GetIt store (the first run, the hourly catch-up). */
export async function syncAllAdsToGetit(db: Db): Promise<{ total: number; results: GetitSyncResult[] }> {
  const c = conf();
  if (!c) return { total: 0, results: [{ product_id: "", name: "", action: "skipped", why: "GetIt chưa cấu hình trên server" }] };
  const { data } = await db.from(CT_TABLES.products).select("id").eq("store_id", c.store).eq("config->>adsPick", "true").returns<Array<{ id: string }>>();
  const results: GetitSyncResult[] = [];
  for (const r of data ?? []) {
    try {
      const one = await syncProductToGetit(db, r.id);
      if (one.action !== "unchanged") console.log("[getit]", one.name, one.action, one.why ?? "");
      results.push(one);
    } catch (e) {
      console.log("[getit]", r.id, "failed", e instanceof Error ? e.message : String(e));
      results.push({ product_id: r.id, name: "", action: "skipped", why: e instanceof Error ? e.message : String(e) });
    }
  }
  return { total: results.length, results };
}

let running = false;

/** POST cron/getit (Bearer CT_CRON_SECRET): the hourly catch-up — new mockups, a failed push. */
export async function cronGetit(authorization: string | null): Promise<NextResponse> {
  const secret = process.env.CT_CRON_SECRET;
  if (!secret) return NextResponse.json({ error: "CT_CRON_SECRET chưa được cấu hình" }, { status: 503 });
  if (authorization !== `Bearer ${secret}`) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const db = ctServiceClient();
  if (!db) return NextResponse.json({ error: "Thiếu service key" }, { status: 503 });
  // ~10-20 s a new card (the full picture goes up): nginx cuts a request at 60 s, so it runs after the answer.
  if (running) return NextResponse.json({ started: false, why: "đang chạy" });
  running = true;
  after(async () => {
    try {
      const out = await syncAllAdsToGetit(db);
      const count = (a: string) => out.results.filter((r) => r.action === a).length;
      console.log("[getit] cron", JSON.stringify({ total: out.total, created: count("created"), updated: count("updated"), unchanged: count("unchanged"), skipped: out.results.filter((r) => r.action === "skipped" && !/không nằm/.test(r.why ?? "")) }));
    } finally {
      running = false;
    }
  });
  return NextResponse.json({ started: true });
}

/** After the response: the product's card follows its change (never blocks or fails the user's request). */
export function getitAfter(productId: string): void {
  if (!getitConfigured()) return;
  const run = async () => {
    const db = ctServiceClient();
    if (!db) return;
    const r = await syncProductToGetit(db, productId).catch((e: unknown) => ({ action: "failed", why: e instanceof Error ? e.message : String(e) }));
    if (r.action !== "skipped" && r.action !== "unchanged") console.log("[getit]", productId, r.action, "why" in r ? r.why ?? "" : "");
  };
  try {
    after(run);
  } catch {
    void run();
  }
}
