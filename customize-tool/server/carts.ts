/**
 * Storefront carts (asked 2026-12-21): every Add to cart of a customised product is kept, so a customer who
 * leaves at checkout before typing an email (Shopify keeps no abandoned checkout then) is still seen.
 *
 *   POST public/carts/:productId — the storefront, right after its preview / print uploads (no session, CORS *).
 *   GET  carts?from=&to=&store=  — the team (session; MCP list_carts goes through the same function).
 *   GET  carts-feed?since=&until=&store= — Internal System's «Giỏ chưa có email» tab, Bearer CT_CARTS_TOKEN.
 *
 * Only our own order files are accepted (customize-tool-orders/<productId>/…): the row can't be used to park links.
 */

import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { CT_TABLES } from "../config";
import type { CtCart, CtCartList } from "../types";
import { queueCartPrint, sweepCartPrints } from "./cart-print";
import { CORS_HEADERS, jsonError, publicError, publicJson } from "./handlers";
import { r2KeyOfUrl } from "./r2";
import { loadStores } from "./stores";
import { ctServiceClient, type CtServiceClient, type CtSession } from "./supabase";

const MAX_BODY = 64 * 1024;
const MAX_FILES = 20;
const MAX_PROPS = 200;
const hits = new Map<string, number[]>();
const LIMIT = { windowMs: 10 * 60 * 1000, max: 60 };

function rateLimited(ip: string): boolean {
  const now = Date.now();
  const list = (hits.get(ip) ?? []).filter((t) => now - t < LIMIT.windowMs);
  const over = list.length >= LIMIT.max;
  if (!over) list.push(now);
  hits.set(ip, list);
  if (hits.size > 5000) hits.clear();
  return over;
}

/** A file url of this product's order uploads, else "". */
function ownFile(url: unknown, productId: string): string {
  const key = r2KeyOfUrl(url);
  return key && key.includes(`-orders/${productId}/`) ? (url as string) : "";
}

/** POST public/carts/:productId */
export async function publicCart(productId: string, raw: string, ip: string): Promise<NextResponse> {
  const db = ctServiceClient();
  if (!db) return publicError("SUPABASE_SERVICE_ROLE_KEY chưa được cấu hình", 501);
  if (raw.length > MAX_BODY) return publicError("Body too large", 413);
  if (rateLimited(ip)) return publicError("Too many requests", 429);
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return publicError("Bad JSON", 400);
  }
  const files = (v: unknown) => (Array.isArray(v) ? v.slice(0, MAX_FILES).map((u) => ownFile(u, productId)) : []);
  const previews = files(body.previews);
  const prints = files(body.prints);
  if (!previews.some(Boolean) && !prints.some(Boolean)) return publicError("No file of this product", 400);
  const properties = (Array.isArray(body.properties) ? body.properties : [])
    .filter((p): p is [string, string] => Array.isArray(p) && typeof p[0] === "string" && typeof p[1] === "string")
    .slice(0, MAX_PROPS)
    // The selection is JSON the print file is drawn from: cut short it is useless.
    .map(([k, v]) => [k.slice(0, 200), v.slice(0, k.startsWith("_ct_selection") ? MAX_BODY : 2000)]);
  const { data: product } = await db
    .from(CT_TABLES.products)
    .select("name, sku, store_id")
    .eq("id", productId)
    .maybeSingle<{ name: string; sku: string | null; store_id: string | null }>();
  if (!product) return publicError("No such product", 404);
  const page = typeof body.page === "string" && /^https?:\/\//.test(body.page) ? body.page.slice(0, 1000) : null;
  const { data: row, error } = await db.from(CT_TABLES.carts).insert({
    product_id: productId,
    store_id: product.store_id,
    product_name: product.name,
    sku: product.sku,
    preview_urls: previews,
    print_urls: prints,
    properties,
    page_url: page,
    ip: ip.slice(0, 100),
  }).select("id").single<{ id: string }>();
  if (error) return publicError(error.message, 500);
  await queueCartPrint(db, row.id, productId);
  void sweepCartPrints().catch(() => undefined);
  return publicJson({ ok: true }, 201);
}

interface CartQuery {
  from: string | null;
  to: string | null;
  store: string | null;
  limit?: number;
}

function isoOrNull(v: string | null | undefined): string | null {
  if (!v) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

async function readCarts(db: CtSession["supabase"] | CtServiceClient, q: CartQuery): Promise<NextResponse> {
  const limit = Math.min(Math.max(q.limit ?? 500, 1), 2000);
  let sel = db.from(CT_TABLES.carts).select("*").order("created_at", { ascending: false }).limit(limit);
  const from = isoOrNull(q.from);
  const to = isoOrNull(q.to);
  if (from) sel = sel.gte("created_at", from);
  if (to) sel = sel.lte("created_at", to);
  if (q.store) sel = sel.eq("store_id", q.store);
  const [{ data, error }, stores] = await Promise.all([sel.returns<Omit<CtCart, "store">[]>(), loadStores(db)]);
  if (error) return jsonError(error.message, 500);
  const byId = new Map(stores.map((s) => [s.id, s]));
  const carts: CtCart[] = (data ?? []).map((c) => {
    const st = c.store_id ? byId.get(c.store_id) : undefined;
    return { ...c, store: st ? { id: st.id, name: st.name, shopDomain: st.shopDomain, publicUrl: st.publicUrl } : null };
  });
  const out: CtCartList = { carts };
  return NextResponse.json(out);
}

/** GET carts — the team. */
export function listCarts(s: CtSession, q: CartQuery): Promise<NextResponse> {
  void sweepCartPrints().catch(() => undefined);
  return readCarts(s.supabase, q);
}

function feedOk(authorization: string | null): boolean {
  const secret = process.env.CT_CARTS_TOKEN;
  if (!secret) return false;
  const got = Buffer.from(authorization ?? "");
  const want = Buffer.from(`Bearer ${secret}`);
  return got.length === want.length && timingSafeEqual(got, want);
}

/** GET carts-feed — Internal System, Bearer CT_CARTS_TOKEN. */
export async function cartsFeed(authorization: string | null, q: CartQuery): Promise<NextResponse> {
  if (!feedOk(authorization)) return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: CORS_HEADERS });
  const db = ctServiceClient();
  if (!db) return jsonError("SUPABASE_SERVICE_ROLE_KEY chưa được cấu hình", 501);
  return readCarts(db, { ...q, limit: q.limit ?? 2000 });
}
