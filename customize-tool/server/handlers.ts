/**
 * API handlers. Each takes the session + parsed request and returns a
 * Response; router.ts maps paths onto them.
 */

import { inChunks } from "./in-chunks";
import { getitAfter } from "./getit-sync";
import { NextResponse } from "next/server";
import { CT_CONFIG, CT_TABLES } from "../config";
import { CT_PHOTO_MULTI_MAX } from "../types";
import type {
  CtPhotoConfig,
  CtPhotoStyleRef,
  CtAiStyle,
  CtAiStyleRef,
  CtAsset,
  CtAssetMeta,
  CtAssetRole,
  CtCreateProductBody,
  CtDeployBody,
  CtDeployResponse,
  CtGeneration,
  CtListPerson,
  CtProduct,
  CtProductConfig,
  CtProductKind,
  CtProductBundle,
  CtProductListRow,
  CtPublicUploadResponse,
  CtPublishResponse,
  CtRegion,
  CtRegionItem,
  CtSaveDesignBody,
  CtShopifyInfo,
  CtShopifyLink,
  CtShopifyStatus,
  CtTemplate,
  CtUpdateAssetBody,
  CtUpdateProductBody,
} from "../types";
import { normalizeProductConfig, normalizeRegion, normalizeSamples, photoLimit } from "../lib/design";
import { CT_DEPLOY_MEDIA_MAX, defaultDeployMedia, effectivePicks, idList, picksAfterDeploy } from "../lib/deploy-media";
import { normalizeCustomerNote, normalizeCustomerPhoto, normalizeDeployDraft } from "../lib/deploy-draft";
import { CT_SKU_FORMAT, normalizeSku, skuProblem } from "../lib/sku";
import { skuTwins, twinProblem } from "./sku-twins";
import { ctServiceClient, type CtServiceClient, type CtSession } from "./supabase";
import { ctLibraryPath, ctPublicUploadPath, ctRemove, ctStoragePath, ctUpload } from "./storage";
import { buildTemplate } from "../lib/template";
import { readImageInfo } from "./image-size";
import { listProviders } from "./ai/providers";
import { startPhotoLog } from "./photo-log";
import { PhotoConfigError, cachedAiResult, jobCutsOut, photoCapabilities, processPhoto, type PhotoJob, type PhotoResult } from "./ai/photo";
import { sweepPhotoCache } from "./photo-cache";
import { isAiStyleRef, isPhotoStyleRef } from "../lib/photo-styles";
import { isAdmin, loadAiStyle, publicAiStyles, refundAiQuota, takeAiQuota, withOneRetry } from "./ai-styles";
import { aiStylesConfigured } from "./ai/style-run";
import { originAllowed } from "./public-guard";
import { printPack, readPrintPackForm } from "./material";
import { takePrintJob } from "./cart-print";
import { deleteClipart, loadProductAssets } from "./library";
import { renameProductFolder } from "./artworks";
import { loadPriceTable } from "./price-tables";
import { loadBaseProduct } from "./base-products";
import { applyBase } from "./artwork-link";
import { createCollection, deployToShopify, listCollections, previewLinks, searchShopifyProducts, setTemplateUrlMetafield, shopifyConfigured, shopifyInfo } from "./shopify";
import { currentStoreId, storeFor, storeOfProduct } from "./stores";
import { templateToCdn, withLiveAiStyles } from "./template-cdn";
import { isStaticTemplate } from "../lib/option-audit";

/** The print file of a static product (its design's own content), stored once — every order carries its url. */
async function staticPrintFile(s: CtSession, product: CtProduct): Promise<string | null> {
  const { loadArtwork, renderArtwork } = await import("./print-render");
  const bundle = await loadArtwork(s.supabase, product.id);
  if (!bundle) return null;
  const png = await renderArtwork(bundle, normalizeProductConfig(product.config).samples, Math.max(bundle.spec?.width ?? 2000, bundle.spec?.height ?? 2000), "print");
  // Named by its content (2026-11-27: every deploy stored a new ~100 MB copy — 834 files / 86 GB for 430 products, 394
  // of them byte-for-byte the same size as an earlier one): the same print is stored once, an old order's url stays.
  const { createHash } = await import("node:crypto");
  const path = `${s.user.id}/${CT_CONFIG.storagePrefix}/${product.id}/static-print/${createHash("sha256").update(png).digest("hex").slice(0, 32)}.png`;
  const { r2Exists, r2PublicUrl } = await import("./r2");
  if (await r2Exists(path).catch(() => false)) return r2PublicUrl(path);
  return ctUpload(path, png, "image/png");
}
import { effectiveOptions, variantProblems } from "../lib/pricing";
import { cleanCustomerName } from "../lib/ai-style-models";

const ROLES: CtAssetRole[] = ["main", "sub", "variant", "rendition", "composite", "mockup", "reference"];

export function jsonError(message: string, status: number): NextResponse {
  return NextResponse.json({ error: message }, { status });
}

export async function ownedProduct(s: CtSession, productId: string): Promise<CtProduct | null> {
  const { data } = await s.supabase.from(CT_TABLES.products).select("*").eq("id", productId).maybeSingle<CtProduct>();
  // Admins have full rights on every product (RLS ct_*_admin_all, migration 026).
  if (!data || (data.user_id !== s.user.id && !(await isAdmin(s)))) return null;
  return data;
}

// ---------------------------------------------------------------------------
// Products
// ---------------------------------------------------------------------------

export async function listProducts(
  s: CtSession,
  search: string,
  kind: CtProductKind | null = null,
  store: string | null = null,
  page: { offset?: number; limit?: number; owners?: "saved" | string[]; hearted?: "all" | "mine"; ads?: boolean } = {},
): Promise<NextResponse> {
  // Paged (found 2026-11-23: a flat 200 cap hid every older product, with no way to reach them).
  const offset = Math.max(0, Math.floor(page.offset ?? 0) || 0);
  const limit = Math.min(1000, Math.max(1, Math.floor(page.limit ?? 200) || 200));
  // One store's artworks / products (migration 032): the asked one, else the user's current store; "all" = every store.
  const storeId = store === "all" ? null : store?.trim() || (await currentStoreId(s.supabase, s.user.id));
  // "Người đăng" (asked 2026-11-24): the people come from the whole list in the DB, not from the page loaded — the
  // filter vanished when the 100 newest were one person's; the ticked ones are kept in ct_user_prefs (migration 038).
  let people: CtListPerson[] = [];
  let activeOwners: string[] = [];
  if (page.owners) {
    const { data } = await s.supabase.rpc("ct_product_owners", { p_store: storeId, p_kind: kind });
    const rows = (data ?? []) as Array<{ user_id: string; name: string | null; n: number | string }>;
    people = rows.map((r) => ({ id: r.user_id, name: r.name || "(không tên)", n: Number(r.n) || 0 }));
    let wanted = page.owners === "saved" ? [] : page.owners;
    if (page.owners === "saved") {
      const { data: pref } = await s.supabase.from(CT_TABLES.userPrefs).select("list_owners").eq("user_id", s.user.id).maybeSingle<{ list_owners: string[] | null }>();
      wanted = pref?.list_owners ?? [];
    }
    // A ticked person with nothing in this list (other store / tab) does not hide everything.
    activeOwners = wanted.filter((id) => people.some((x) => x.id === id));
  }
  let q = s.supabase
    .from(CT_TABLES.products)
    // "Đã thả tim" (migration 044; 2026-12-14: everyone's hearts by default, "mine" = only the caller's) — joined in the DB so paging and the count hold.
    .select(`*, main_asset:ct_assets!ct_products_main_asset_fk(url,width,height), base_product:ct_base_products(id,name)${page.hearted ? ", ct_product_hearts!inner(user_id)" : ""}`, { count: "exact" })
    // Newest made first — not the last one edited (asked 2026-10-29: opening a product must not move it up).
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .range(offset, offset + limit - 1);
  if (search) q = q.ilike("name", `%${search}%`);
  if (kind) q = q.eq("kind", kind);
  if (storeId) q = q.eq("store_id", storeId);
  if (activeOwners.length) q = q.in("user_id", activeOwners);
  // "Chạy ads" (fixed 2026-12-15): filtered in the DB — on the loaded 100 only, older picked products never showed.
  if (page.ads) q = q.eq("config->>adsPick", "true");
  if (page.hearted === "mine") q = q.eq("ct_product_hearts.user_id", s.user.id);
  const { data, error, count } = await q.returns<Omit<CtProductListRow, "mockup_url">[]>();
  if (error) return jsonError(error.message, 500);
  const total = count ?? offset + (data?.length ?? 0);
  const more = offset + (data?.length ?? 0) < total;
  // The card shows the product as it is sold: its first mockup (oldest = the straight-on one).
  const ids = (data ?? []).map((p) => p.id);
  // In slices (found 2026-11-20: 162 products → one `in(...)` URL nginx refused with 502, every card lost its mockup).
  type MockupRow = { id: string; name: string; product_id: string; url: string };
  const mockups = ids.length
    ? (await inChunks(ids, (chunk) => s.supabase.from(CT_TABLES.assets).select("id, name, product_id, url").in("product_id", chunk).eq("role", "mockup").order("created_at").returns<MockupRow[]>()).catch((): MockupRow[] => []))
    : [];
  // Picture 1 of the product's Shopify order ("Ảnh sản phẩm", asked 2026-11-19), else its oldest mockup.
  const first = new Map<string, string>();
  const byProduct = new Map<string, Array<{ id: string; name: string; product_id: string; url: string }>>();
  for (const m of mockups ?? []) byProduct.set(m.product_id, [...(byProduct.get(m.product_id) ?? []), m]);
  for (const p of data ?? []) {
    const mine = byProduct.get(p.id);
    if (!mine?.length) continue;
    const cfg = normalizeProductConfig(p.config);
    const on = defaultDeployMedia(mine, effectivePicks(mine, cfg, p.shopify?.media));
    first.set(p.id, mine.find((m) => m.id === on[0])?.url ?? mine[0].url);
  }
  // An artwork's card (its main asset is often a transparent sheet): its saved print file ("Lưu artwork" —
  // server/artworks.ts), else a version's picture (meta.thumb), else a mockup of a product made from it.
  const art = new Map<string, string>();
  if (kind === "artwork" && ids.length) {
    const rows = await inChunks(ids, (chunk) =>
      s.supabase.from(CT_TABLES.assets).select("url, meta->artwork->>productId").is("product_id", null).in("meta->artwork->>productId", chunk).order("created_at").returns<Array<{ url: string; productId: string }>>(),
    ).catch((): Array<{ url: string; productId: string }> => []);
    for (const r of rows) if (!art.has(r.productId)) art.set(r.productId, r.url);
    const thumbs = await inChunks(ids, (chunk) =>
      s.supabase.from(CT_TABLES.assets).select("product_id, thumb:meta->>thumb").in("product_id", chunk).eq("role", "main").not("meta->>thumb", "is", null).order("created_at").returns<Array<{ product_id: string; thumb: string }>>(),
    ).catch((): Array<{ product_id: string; thumb: string }> => []);
    for (const t of thumbs) if (!art.has(t.product_id)) art.set(t.product_id, t.thumb);
    const { data: made } = await s.supabase.from(CT_TABLES.products).select("id, artworkId:config->artworkLink->>artworkId").eq("kind", "product").returns<Array<{ id: string; artworkId: string | null }>>();
    const madeIds = (made ?? []).filter((m) => m.artworkId && !art.has(m.artworkId)).map((m) => m.id);
    if (madeIds.length) {
      const shots = await inChunks(madeIds, (chunk) => s.supabase.from(CT_TABLES.assets).select("product_id, url").in("product_id", chunk).eq("role", "mockup").order("created_at").returns<Array<{ product_id: string; url: string }>>()).catch(
        (): Array<{ product_id: string; url: string }> => [],
      );
      const artOf = new Map((made ?? []).map((m) => [m.id, m.artworkId]));
      for (const sh of shots) {
        const a = artOf.get(sh.product_id);
        if (a && !art.has(a)) art.set(a, sh.url);
      }
    }
  }
  // A bộ made from picked layers (server/char/extract-set.ts) keeps them on a product of its own: a library item, not
  // a product to sell — listed in Thư viện, not here.
  const { data: extracted } = await s.supabase.from(CT_TABLES.charProjects).select("product_ids").not("brief->extracted->>productId", "is", null).returns<Array<{ product_ids: string[] | null }>>();
  const hidden = new Set((extracted ?? []).flatMap((x) => x.product_ids ?? []));
  // Artwork ↔ products (server/artwork-link.ts): the source of a made product, newer or not; how many use an artwork.
  const links = new Map((data ?? []).flatMap((p) => { const l = normalizeProductConfig(p.config).artworkLink; return l ? [[p.id, l] as const] : []; }));
  const sourceIds = [...new Set([...links.values()].map((l) => l.artworkId))];
  const sources = sourceIds.length
    ? await inChunks(sourceIds, (chunk) => s.supabase.from(CT_TABLES.products).select("id,name,config").in("id", chunk).returns<Array<Pick<CtProduct, "id" | "name" | "config">>>()).catch((): Array<Pick<CtProduct, "id" | "name" | "config">> => [])
    : [];
  const sourceById = new Map((sources ?? []).map((x) => [x.id, x]));
  const users = new Map<string, number>();
  for (const l of links.values()) users.set(l.artworkId, (users.get(l.artworkId) ?? 0) + 1);
  // An artwork's products may be outside this page (kind filter): count them on their own.
  if (kind === "artwork" && ids.length) {
    const { data: made } = await s.supabase.from(CT_TABLES.products).select("config->artworkLink->>artworkId").eq("kind", "product").returns<Array<{ artworkId: string | null }>>();
    users.clear();
    for (const m of made ?? []) if (m.artworkId) users.set(m.artworkId, (users.get(m.artworkId) ?? 0) + 1);
  }
  // Who made each one (asked 2026-11-20 "hiển thị thêm người đăng"): nickname, else email.
  const ownerIds = [...new Set((data ?? []).map((p) => p.user_id).filter(Boolean))];
  const owners = new Map<string, string>();
  if (ownerIds.length) {
    const { data: profiles } = await s.supabase.from("user_profiles").select("user_id,nickname,email").in("user_id", ownerIds).returns<Array<{ user_id: string; nickname: string | null; email: string | null }>>();
    for (const p of profiles ?? []) owners.set(p.user_id, p.nickname || p.email || "");
  }
  // Hearts of this page (migration 044): the count and whether the caller gave one.
  const hearts = new Map<string, number>();
  const myHearts = new Set<string>();
  if (ids.length) {
    const rows = await inChunks(ids, (chunk) => s.supabase.from(CT_TABLES.productHearts).select("product_id, user_id").in("product_id", chunk).returns<Array<{ product_id: string; user_id: string }>>()).catch(
      (): Array<{ product_id: string; user_id: string }> => [],
    );
    for (const r of rows) {
      hearts.set(r.product_id, (hearts.get(r.product_id) ?? 0) + 1);
      if (r.user_id === s.user.id) myHearts.add(r.product_id);
    }
  }
  const products: CtProductListRow[] = (data ?? [])
    .filter((p) => !hidden.has(p.id))
    .map((row) => {
      // The "Đã thả tim" join's column is not part of the row.
      const { ct_product_hearts: _joined, ...p } = row as typeof row & { ct_product_hearts?: unknown };
      void _joined;
      const l = links.get(p.id);
      const src = l ? sourceById.get(l.artworkId) : undefined;
      return {
        ...p,
        mockup_url: kind === "artwork" ? null : (first.get(p.id) ?? null),
        preview_url: art.get(p.id) ?? null,
        artwork_from: l ? { id: l.artworkId, name: src?.name ?? "(artwork đã xoá)", outdated: !!src && normalizeProductConfig(src.config).artworkRevision > l.revision } : null,
        artwork_users: users.get(p.id) ?? 0,
        owner_name: owners.get(p.user_id) || null,
        hearts: hearts.get(p.id) ?? 0,
        hearted: myHearts.has(p.id),
      };
    });
  return NextResponse.json({ products, total, more, next: offset + (data?.length ?? 0), ...(page.owners ? { people, owners: activeOwners } : {}) });
}

/**
 * Heart / un-heart a product (migration 044, asked 2026-12-04): any signed-in user, on any product they can see — not
 * only their own. Answers the product's heart count and the caller's state. Web PUT products/:id/heart, MCP heart_product.
 */
export async function setProductHeart(s: CtSession, productId: string, on: boolean): Promise<NextResponse> {
  const { data: product } = await s.supabase.from(CT_TABLES.products).select("id, name").eq("id", productId).maybeSingle<{ id: string; name: string }>();
  if (!product) return jsonError("Không tìm thấy sản phẩm", 404);
  const { error } = on
    ? await s.supabase.from(CT_TABLES.productHearts).upsert({ product_id: productId, user_id: s.user.id }, { onConflict: "product_id,user_id", ignoreDuplicates: true })
    : await s.supabase.from(CT_TABLES.productHearts).delete().eq("product_id", productId).eq("user_id", s.user.id);
  if (error) return jsonError(error.message, 500);
  const { count } = await s.supabase.from(CT_TABLES.productHearts).select("product_id", { count: "exact", head: true }).eq("product_id", productId);
  return NextResponse.json({ productId, name: product.name, hearted: on, hearts: count ?? 0 });
}

/** The people the user ticked in the list's "Người đăng" filter (migration 038); [] = everyone. */
export async function saveListOwners(s: CtSession, body: unknown): Promise<NextResponse> {
  const raw = (body as { owners?: unknown } | null)?.owners;
  if (!Array.isArray(raw)) return jsonError("Thiếu owners", 400);
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const owners = [...new Set(raw.filter((x): x is string => typeof x === "string" && uuid.test(x)))].slice(0, 200);
  const { error } = await s.supabase.from(CT_TABLES.userPrefs).upsert({ user_id: s.user.id, list_owners: owners, updated_at: new Date().toISOString() }, { onConflict: "user_id" });
  if (error) return jsonError(error.message, 500);
  return NextResponse.json({ owners });
}

/** The product just older and just newer than this one, in the list's order (created_at, then id) — same store, same
 * kind, and the people ticked in "Người đăng" when any of them posted there (asked 2026-11-24: ‹ › in the editor). */
export async function productNeighbors(s: CtSession, productId: string): Promise<NextResponse> {
  const { data: cur } = await s.supabase
    .from(CT_TABLES.products)
    .select("id, created_at, kind, store_id")
    .eq("id", productId)
    .maybeSingle<{ id: string; created_at: string; kind: CtProductKind; store_id: string | null }>();
  if (!cur) return jsonError("Không tìm thấy sản phẩm", 404);
  const [{ data: pref }, { data: ppl }] = await Promise.all([
    s.supabase.from(CT_TABLES.userPrefs).select("list_owners").eq("user_id", s.user.id).maybeSingle<{ list_owners: string[] | null }>(),
    s.supabase.rpc("ct_product_owners", { p_store: cur.store_id, p_kind: cur.kind }),
  ]);
  const present = new Set(((ppl ?? []) as Array<{ user_id: string }>).map((r) => r.user_id));
  const owners = (pref?.list_owners ?? []).filter((id) => present.has(id));
  // Quoted: a timestamp holds ":" "." "+", reserved in PostgREST's or() (several products made in one insert share it).
  const at = `"${cur.created_at}"`;
  const side = (newer: boolean) => {
    const op = newer ? "gt" : "lt";
    let q = s.supabase
      .from(CT_TABLES.products)
      .select("id, name")
      .eq("kind", cur.kind)
      .or(`created_at.${op}.${at},and(created_at.eq.${at},id.${op}.${cur.id})`)
      .order("created_at", { ascending: newer })
      .order("id", { ascending: newer })
      .limit(1);
    q = cur.store_id ? q.eq("store_id", cur.store_id) : q.is("store_id", null);
    if (owners.length) q = q.in("user_id", owners);
    return q.maybeSingle<{ id: string; name: string }>();
  };
  const [older, newer] = await Promise.all([side(false), side(true)]);
  if (older.error || newer.error) return jsonError((older.error ?? newer.error)!.message, 500);
  return NextResponse.json({ older: older.data ?? null, newer: newer.data ?? null });
}

export async function createProduct(s: CtSession, body: CtCreateProductBody): Promise<NextResponse> {
  const name = (body.name ?? "").trim();
  if (!name) return jsonError("Thiếu tên sản phẩm", 400);
  const { data, error } = await s.supabase
    .from(CT_TABLES.products)
    .insert({ user_id: s.user.id, name })
    .select("*")
    .single<CtProduct>();
  if (error) return jsonError(error.message, 500);
  return NextResponse.json({ product: data }, { status: 201 });
}

export async function getBundle(s: CtSession, productId: string): Promise<NextResponse> {
  const { data: product } = await s.supabase.from(CT_TABLES.products).select("*").eq("id", productId).maybeSingle<CtProduct>();
  if (!product) return jsonError("Không tìm thấy sản phẩm", 404);

  const [regions, generations] = await Promise.all([
    s.supabase.from(CT_TABLES.regions).select("*").eq("product_id", productId).order("sort_order").returns<CtRegion[]>(),
    s.supabase
      .from(CT_TABLES.generations)
      .select("*")
      .eq("product_id", productId)
      .order("created_at", { ascending: false })
      .limit(50)
      .returns<CtGeneration[]>(),
  ]);
  const regionIds = (regions.data ?? []).map((r) => r.id);
  const items = { data: (await inChunks(regionIds, (ids) => s.supabase.from(CT_TABLES.items).select("*").in("region_id", ids).returns<CtRegionItem[]>())).sort((a, b) => a.sort_order - b.sort_order) };

  // The product's own assets + the library cliparts its zones / main versions use.
  const assets = await loadProductAssets(s.supabase, product, items.data ?? [], regions.data ?? []);

  const bundle: CtProductBundle = {
    product,
    assets,
    regions: regions.data ?? [],
    items: items.data ?? [],
    generations: generations.data ?? [],
  };
  return NextResponse.json(bundle);
}

export async function updateProduct(s: CtSession, productId: string, body: CtUpdateProductBody): Promise<NextResponse> {
  const product = await ownedProduct(s, productId);
  if (!product) return jsonError("Không có quyền sửa sản phẩm này", 403);
  const patch: Omit<CtUpdateProductBody, "samples"> & { config?: CtProductConfig } = {};
  // Design samples: only that part of the stored config changes.
  if (body.samples !== undefined) patch.config = { ...normalizeProductConfig(product.config), samples: normalizeSamples(body.samples) };
  // Mockup order / unticked ones (asked 2026-11-19): only those two lists change.
  if (body.mockupOrder !== undefined || body.mockupOff !== undefined) {
    const cfg = patch.config ?? normalizeProductConfig(product.config);
    patch.config = { ...cfg, ...(body.mockupOrder !== undefined ? { mockupOrder: idList(body.mockupOrder) } : {}), ...(body.mockupOff !== undefined ? { mockupOff: idList(body.mockupOff) } : {}) };
  }
  // The Deploy page's Lưu nháp (asked 2026-11-20): the draft (null = drop it) and / or the customer note box.
  if (body.deployDraft !== undefined || body.customerNote !== undefined || body.customerPhoto !== undefined) {
    const cfg = patch.config ?? normalizeProductConfig(product.config);
    patch.config = {
      ...cfg,
      ...(body.deployDraft !== undefined ? { deployDraft: body.deployDraft === null ? null : normalizeDeployDraft({ ...body.deployDraft, savedAt: new Date().toISOString() }) } : {}),
      ...(body.customerNote !== undefined ? { customerNote: normalizeCustomerNote(body.customerNote) } : {}),
      ...(body.customerPhoto !== undefined ? { customerPhoto: normalizeCustomerPhoto(body.customerPhoto) } : {}),
    };
  }
  // Ads pick (asked 2026-12-03): deployed products only, kept in FlexiPrint.
  if (body.adsPick !== undefined) {
    if (body.adsPick && !product.shopify) return jsonError(`“${product.name}” chưa deploy — chỉ chọn chạy ads sản phẩm đã lên Shopify`, 400);
    patch.config = { ...(patch.config ?? normalizeProductConfig(product.config)), adsPick: !!body.adsPick };
  }
  if (typeof body.name === "string" && body.name.trim()) patch.name = body.name.trim();
  // The SKU box (lib/sku.ts, asked 2026-11-24): typed any way, stored in the standard form; never another product's.
  if (body.sku !== undefined) {
    const typed = (body.sku ?? "").trim();
    const sku = typed ? normalizeSku(typed) : null;
    if (typed && !sku) return jsonError(`SKU “${typed}” không đúng chuẩn ${CT_SKU_FORMAT}`, 400);
    const twins = sku ? await skuTwins(s, product, sku) : [];
    if (twins.length) return jsonError(twinProblem(sku, twins) ?? "SKU trùng", 409);
    patch.sku = sku;
  }
  if (body.status === "draft" || body.status === "ready" || body.status === "archived") patch.status = body.status;
  if (body.main_asset_id !== undefined) patch.main_asset_id = body.main_asset_id;
  if (body.thumbnail_url !== undefined) patch.thumbnail_url = body.thumbnail_url;
  if (typeof body.notes === "string") patch.notes = body.notes;
  // A product (what is sold) moves to another base product: variants, price, khuôn, phôi (applyBase below). An
  // artwork's base is the one it is viewed on (its print area, khuôn and phôi in Xem trước / File in) — it can be used
  // on any other base.
  if (body.base_product_id !== undefined) {
    if (!body.base_product_id || !(await loadBaseProduct(s.supabase, body.base_product_id))) return jsonError("Không tìm thấy product base", 404);
    patch.base_product_id = body.base_product_id;
  }
  const { data, error } = await s.supabase.from(CT_TABLES.products).update(patch).eq("id", productId).select("*").single<CtProduct>();
  if (error) return jsonError(error.message, 500);
  if (patch.base_product_id && patch.base_product_id !== product.base_product_id && data?.kind === "product") {
    try {
      return NextResponse.json({ product: await applyBase(s.supabase, data) });
    } catch (e) {
      return jsonError(e instanceof Error ? e.message : "Không ghép được artwork lên base mới", 500);
    }
  }
  // Its folder in the library (artworks, a v2 set's cliparts) carries its name.
  if (patch.name && patch.name !== product.name) await renameProductFolder(s.supabase, productId, patch.name);
  // "Chạy ads" → GetIt (server/getit-sync.ts): the product's card follows the pick, its name, its picture order.
  if (data?.kind === "product" && normalizeProductConfig(data.config).adsPick) getitAfter(productId);
  return NextResponse.json({ product: data });
}

export async function deleteProduct(s: CtSession, productId: string): Promise<NextResponse> {
  if (!(await ownedProduct(s, productId))) return jsonError("Không có quyền xoá sản phẩm này", 403);
  // An artwork that products were made from: they read its pictures (server/artwork-link.ts).
  const { data: users } = await s.supabase.from(CT_TABLES.products).select("name").eq("config->artworkLink->>artworkId", productId).returns<Array<{ name: string }>>();
  if (users?.length) return jsonError(`Artwork này đang dùng ở ${users.length} sản phẩm (${users.map((u) => u.name).slice(0, 3).join(", ")}) — xoá các sản phẩm đó trước`, 409);
  const { data: assets } = await s.supabase.from(CT_TABLES.assets).select("storage_path").eq("product_id", productId);
  await ctRemove((assets ?? []).map((a: { storage_path: string }) => a.storage_path));
  const { error } = await s.supabase.from(CT_TABLES.products).delete().eq("id", productId);
  if (error) return jsonError(error.message, 500);
  return new NextResponse(null, { status: 204 });
}

export async function saveDesign(s: CtSession, productId: string, body: CtSaveDesignBody): Promise<NextResponse> {
  const owned = await ownedProduct(s, productId);
  if (!owned) return jsonError("Không có quyền sửa sản phẩm này", 403);
  const regions = Array.isArray(body.regions) ? body.regions : [];
  const regionIds = new Set(regions.map((r) => r.id));
  const items = (Array.isArray(body.items) ? body.items : []).filter((i) => regionIds.has(i.region_id));
  const { error } = await s.supabase.rpc("ct_save_design", {
    p_product_id: productId,
    p_regions: regions.map((r, i) => ({ ...r, sort_order: i })),
    p_items: items,
  });
  if (error) return jsonError(error.message, 500);
  if (body.config) {
    const { error: cfgErr } = await s.supabase
      .from(CT_TABLES.products)
      // The versions' AI phôi are written by the server alone (server/version-phoi.ts), customerPhoi by deploy and
      // previewBox by the deploy page's preview position:
      // the stored values stay.
      .update({
        config: withArtworkRevision(
          {
            ...normalizeProductConfig(body.config),
            versionPhoi: normalizeProductConfig(owned.config).versionPhoi,
            customerPhoi: normalizeProductConfig(owned.config).customerPhoi,
            // Set by POST products/:id/multi-photo.
            multiPhoto: normalizeProductConfig(owned.config).multiPhoto,
            // Written when mockups are made (server/product-mockups.ts).
            mockupBlocks: normalizeProductConfig(owned.config).mockupBlocks,
            mockupBaseRefs: normalizeProductConfig(owned.config).mockupBaseRefs,
            mockupVary: normalizeProductConfig(owned.config).mockupVary,
            // Set by "Ảnh sản phẩm" / a deploy (PATCH products/:id mockupOrder / mockupOff).
            mockupOrder: normalizeProductConfig(owned.config).mockupOrder,
            mockupOff: normalizeProductConfig(owned.config).mockupOff,
            // Set on the deploy page only (POST products/:id/preview-box).
            previewBox: normalizeProductConfig(owned.config).previewBox,
            // Set by the deploy page's Lưu nháp / deploy (PATCH products/:id deployDraft / customerNote).
            deployDraft: normalizeProductConfig(owned.config).deployDraft,
            customerNote: normalizeProductConfig(owned.config).customerNote,
            customerPhoto: normalizeProductConfig(owned.config).customerPhoto,
          },
          owned,
        ),
      })
      .eq("id", productId);
    if (cfgErr) return jsonError(missingMigration(cfgErr.message) ?? cfgErr.message, 500);
  }
  return NextResponse.json({ ok: true });
}

/**
 * The artwork bookkeeping is the server's (never the editor's copy, which may be stale): a product made from an
 * artwork keeps its link as stored; an artwork's save is one more revision (products made from it then show
 * "Có bản artwork mới").
 */
function withArtworkRevision(cfg: CtProductConfig, stored: CtProduct): CtProductConfig {
  const prev = normalizeProductConfig(stored.config);
  if (prev.artworkLink) return { ...cfg, artworkLink: prev.artworkLink, artworkRevision: prev.artworkRevision };
  return { ...cfg, artworkLink: null, artworkRevision: prev.artworkRevision + 1 };
}

/** Friendlier error when migrations/002 has not been run yet. */
function missingMigration(message: string): string | null {
  return /config|published_|ct_templates/.test(message) && /does not exist|schema cache|Could not find/i.test(message)
    ? `Thiếu migration: chạy customize-tool/migrations/002_customize_tool_publish.sql trên Supabase (${message})`
    : null;
}

// ---------------------------------------------------------------------------
// Publish (Shopify storefront template)
// ---------------------------------------------------------------------------

export async function publish(s: CtSession, productId: string, origin: string): Promise<NextResponse> {
  const product = await ownedProduct(s, productId);
  if (!product) return jsonError("Không có quyền publish sản phẩm này", 403);
  const r = await publishTemplate(s, product, origin);
  if ("error" in r) return jsonError(r.error, r.status);
  // Already on Shopify: its page reads the new version from the CDN (server/template-cdn.ts).
  if (r.product.shopify?.productId) {
    const store = await storeOfProduct(s.supabase, r.product).catch(() => null);
    if (store) await setTemplateUrlMetafield(store, r.product.shopify.productId, r.cdnUrl).catch((e: Error) => console.warn("[ct] template_url", e.message));
  }
  return NextResponse.json({ product: r.product, publish: r.publish });
}

/**
 * POST products/:id/photo-multi { on, max?, layer?, exact? } (exact: the customer must add exactly max photos) — "Nhiều ảnh trong một ô" (CtPhotoConfig.multi, asked 2026-12-01): the
 * customer adds 1..max photos in ONE photo zone and its AI style draws one picture from all of them. `layer` = a photo
 * layer's name or label (part of it, any case) — every version's layer of that name; absent = every AI upload zone.
 * The editor's tick (inspector "Cho khách tải nhiều ảnh") writes the same fields through Save. A product made from an
 * artwork: the artwork's layer gets it too, so a later sync keeps it. Published → published again at once.
 */
export async function setPhotoMulti(s: CtSession, productId: string, body: unknown, origin: string): Promise<NextResponse> {
  const product = await ownedProduct(s, productId);
  if (!product) return jsonError("Không có quyền sửa sản phẩm này", 403);
  const b = (body && typeof body === "object" ? body : {}) as { on?: unknown; max?: unknown; layer?: unknown; exact?: unknown };
  if (typeof b.on !== "boolean") return jsonError("on phải là true hoặc false", 400);
  if (b.exact !== undefined && typeof b.exact !== "boolean") return jsonError("exact phải là true hoặc false", 400);
  const max = b.max === undefined || b.max === null ? 0 : Math.round(Number(b.max));
  if (!Number.isFinite(max) || max < 0 || max > CT_PHOTO_MULTI_MAX) return jsonError(`max: 0 (= ${CT_PHOTO_MULTI_MAX}) đến ${CT_PHOTO_MULTI_MAX}`, 400);
  const zones = await photoZones(s, productId, b.layer, (r) => r.config.photo.styles.some(isAiStyleRef));
  if (typeof zones === "string") return jsonError(zones, zones.startsWith("Không đọc") ? 500 : 400);
  const patch = (cfg: CtRegion["config"]): CtRegion["config"] => ({ ...cfg, photo: { ...cfg.photo, multi: b.on ? true : undefined, maxPhotos: b.on && max ? max : undefined, exactPhotos: b.on && (b.exact === undefined ? cfg.photo.exactPhotos : b.exact) ? true : undefined } });
  const done = await patchPhotoZones(s, product, zones, patch);
  if (typeof done === "string") return jsonError(done, 500);
  const layers = zones.map((r) => ({ id: r.id, name: r.name, label: r.config.photo.label }));
  const out = { on: b.on, max: b.on ? max || CT_PHOTO_MULTI_MAX : 1, exact: b.on && b.exact === true, layers, artworkLayers: done };
  if (!product.published_version) return NextResponse.json({ ...out, published: false });
  const res = await publish(s, productId, origin);
  if (!res.ok) return res;
  const pub = (await res.json()) as { publish: CtPublishResponse };
  return NextResponse.json({ ...out, published: true, version: pub.publish.version });
}

/**
 * POST products/:id/photo-fade { on, layer? } — "Làm mờ mép ảnh" of a photo zone (CtPhotoConfig.noFade, asked 2026-12-01,
 * Caridora: a 9-cell grid fills its whole zone, the fade ate the top row's hair and the bottom row's shirts). on = the
 * cropped edge fades (the default), off = the picture keeps hard edges. `layer` as photo-multi; absent = every upload
 * zone. Same as the inspector tick; artwork layer too; republished at once.
 */
export async function setPhotoFade(s: CtSession, productId: string, body: unknown, origin: string): Promise<NextResponse> {
  const product = await ownedProduct(s, productId);
  if (!product) return jsonError("Không có quyền sửa sản phẩm này", 403);
  const b = (body && typeof body === "object" ? body : {}) as { on?: unknown; layer?: unknown };
  if (typeof b.on !== "boolean") return jsonError("on phải là true hoặc false", 400);
  const zones = await photoZones(s, productId, b.layer, () => true);
  if (typeof zones === "string") return jsonError(zones, zones.startsWith("Không đọc") ? 500 : 400);
  const patch = (cfg: CtRegion["config"]): CtRegion["config"] => ({ ...cfg, photo: { ...cfg.photo, noFade: b.on ? undefined : true } });
  const done = await patchPhotoZones(s, product, zones, patch);
  if (typeof done === "string") return jsonError(done, 500);
  const out = { fade: b.on, layers: zones.map((r) => ({ id: r.id, name: r.name, label: r.config.photo.label })), artworkLayers: done };
  if (!product.published_version) return NextResponse.json({ ...out, published: false });
  const res = await publish(s, productId, origin);
  if (!res.ok) return res;
  const pub = (await res.json()) as { publish: CtPublishResponse };
  return NextResponse.json({ ...out, published: true, version: pub.publish.version });
}

/** A product's customer-upload photo zones (not name-only) passing `ok`, whose name / label holds `layer`; or the error. */
async function photoZones(s: CtSession, productId: string, layer: unknown, ok: (r: CtRegion) => boolean): Promise<CtRegion[] | string> {
  const want = typeof layer === "string" ? layer.trim().toLowerCase() : "";
  const { data: rows, error } = await s.supabase.from(CT_TABLES.regions).select("*").eq("product_id", productId).returns<CtRegion[]>();
  if (error) return `Không đọc được lớp: ${error.message}`;
  const zones = (rows ?? [])
    .filter((r) => r.kind === "photo")
    .map(normalizeRegion)
    .filter((r) => r.config.photo.input !== "name" && ok(r))
    .filter((r) => !want || r.name.toLowerCase().includes(want) || r.config.photo.label.toLowerCase().includes(want));
  return zones.length ? zones : want ? `Không có lớp ảnh khách nào hợp lệ tên "${layer}"` : "Sản phẩm không có lớp ảnh khách hợp lệ";
}

/** Writes `patch` on the zones and (a product made from an artwork) on the artwork's own layers → artwork layers set. */
async function patchPhotoZones(s: CtSession, product: CtProduct, zones: CtRegion[], patch: (cfg: CtRegion["config"]) => CtRegion["config"]): Promise<number | string> {
  for (const r of zones) {
    const { error } = await s.supabase.from(CT_TABLES.regions).update({ config: patch(r.config) }).eq("id", r.id);
    if (error) return error.message;
  }
  // Made from an artwork: the artwork's own layers too (product layer id = regionMap[artwork layer id]).
  const link = normalizeProductConfig(product.config).artworkLink;
  let artworkLayers = 0;
  if (link) {
    const back = new Map(Object.entries(link.regionMap).map(([artId, mine]) => [mine, artId]));
    const ids = zones.map((r) => back.get(r.id)).filter((x): x is string => Boolean(x));
    const { data: arts } = ids.length ? await s.supabase.from(CT_TABLES.regions).select("*").in("id", ids).returns<CtRegion[]>() : { data: [] as CtRegion[] };
    for (const r of (arts ?? []).map(normalizeRegion)) {
      const { error } = await s.supabase.from(CT_TABLES.regions).update({ config: patch(r.config) }).eq("id", r.id);
      if (!error) artworkLayers++;
    }
  }
  return artworkLayers;
}

/**
 * POST products/:id/multi-photo { on } — "Popup nhiều ảnh" (CtProductConfig.multiPhoto): the Deploy page's tick and the MCP
 * set_multi_photo. A product already published is published again at once, so its Shopify page reads the flag now.
 */
export async function setMultiPhoto(s: CtSession, productId: string, body: unknown, origin: string): Promise<NextResponse> {
  const product = await ownedProduct(s, productId);
  if (!product) return jsonError("Không có quyền sửa sản phẩm này", 403);
  const on = body && typeof body === "object" ? (body as { on?: unknown }).on : undefined;
  if (typeof on !== "boolean") return jsonError("on phải là true hoặc false", 400);
  const config = { ...normalizeProductConfig(product.config), multiPhoto: on };
  const { data, error } = await s.supabase.from(CT_TABLES.products).update({ config }).eq("id", productId).select("*").single<CtProduct>();
  if (error || !data) return jsonError(error?.message ?? "Không lưu được", 500);
  if (!data.published_version) return NextResponse.json({ product: data, published: false });
  const res = await publish(s, productId, origin);
  if (!res.ok) return res;
  const out = (await res.json()) as { product: CtProduct; publish: CtPublishResponse };
  return NextResponse.json({ product: out.product, published: true, version: out.publish.version });
}

/** The storefront template of the saved design as the next version would carry it (publish, and the MCP check_deploy). */
export async function productTemplate(
  s: CtSession,
  product: CtProduct,
): Promise<{ template: CtTemplate; version: number; publishedAt: string } | { error: string; status: number }> {
  const productId = product.id;
  const [regions, last] = await Promise.all([
    s.supabase.from(CT_TABLES.regions).select("*").eq("product_id", productId).returns<CtRegion[]>(),
    s.supabase
      .from(CT_TABLES.templates)
      .select("version")
      .eq("product_id", productId)
      .order("version", { ascending: false })
      .limit(1)
      .maybeSingle<{ version: number }>(),
  ]);
  if (last.error) return { error: missingMigration(last.error.message) ?? last.error.message, status: 500 };
  const regionIds = (regions.data ?? []).map((r) => r.id);
  const items = { data: await inChunks(regionIds, (ids) => s.supabase.from(CT_TABLES.items).select("*").in("region_id", ids).returns<CtRegionItem[]>()) };
  const assets = await loadProductAssets(s.supabase, product, items.data ?? [], regions.data ?? []);

  const version = (last.data?.version ?? 0) + 1;
  const publishedAt = new Date().toISOString();
  // AI styles the zones offer: the template carries their names only.
  const aiRefs = (regions.data ?? [])
    .map(normalizeRegion)
    .filter((r) => r.kind === "photo")
    .flatMap((r) => r.config.photo.styles.filter(isAiStyleRef));
  const aiStyles = await publicAiStyles(s.supabase, aiRefs);
  let template: CtTemplate;
  try {
    template = buildTemplate({
      product,
      assets,
      regions: regions.data ?? [],
      items: items.data ?? [],
      version,
      publishedAt,
      aiStyles,
    });
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Không dựng được template", status: 400 };
  }
  return { template, version, publishedAt };
}

/** Snapshot the saved design into the next ct_templates version (what the storefront loads). */
async function publishTemplate(
  s: CtSession,
  product: CtProduct,
  origin: string,
): Promise<{ product: CtProduct; publish: CtPublishResponse; cdnUrl: string | null; template: CtTemplate } | { error: string; status: number }> {
  const productId = product.id;
  const built = await productTemplate(s, product);
  if ("error" in built) return built;
  const { template, version, publishedAt } = built;

  const { error } = await s.supabase
    .from(CT_TABLES.templates)
    .insert({ product_id: productId, version, template, published_by: s.user.id, published_at: publishedAt });
  if (error) return { error: missingMigration(error.message) ?? error.message, status: 500 };

  const { data: updated, error: upErr } = await s.supabase
    .from(CT_TABLES.products)
    .update({ status: "ready", published_version: version, published_at: publishedAt })
    .eq("id", productId)
    .select("*")
    .single<CtProduct>();
  if (upErr) return { error: upErr.message, status: 500 };

  return {
    product: updated,
    publish: { version, publishedAt, templateUrl: `${origin}${CT_CONFIG.apiBase}/public/templates/${productId}` },
    // The copy the storefront reads (server/template-cdn.ts); null = it reads flexi2.
    cdnUrl: await templateToCdn(s.supabase, template),
    template,
  };
}

// ---------------------------------------------------------------------------
// Deploy sản phẩm: template + Shopify product with the price table's variants (server/shopify.ts)
// ---------------------------------------------------------------------------

const SHOPIFY_STATUSES: CtShopifyStatus[] = ["ACTIVE", "DRAFT", "ARCHIVED"];

export function readDeployBody(raw: unknown): CtDeployBody | null {
  if (!raw || typeof raw !== "object") return null;
  const b = raw as Partial<CtDeployBody>;
  const title = typeof b.title === "string" ? b.title.trim().slice(0, 255) : "";
  if (!title || typeof b.priceTableId !== "string" || !b.priceTableId) return null;
  const strings = (v: unknown, max: number) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.trim() !== "").map((x) => x.trim()).slice(0, max) : []);
  return {
    priceTableId: b.priceTableId,
    title,
    descriptionHtml: typeof b.descriptionHtml === "string" ? b.descriptionHtml.slice(0, 60000) : "",
    status: SHOPIFY_STATUSES.includes(b.status as CtShopifyStatus) ? (b.status as CtShopifyStatus) : "ACTIVE",
    vendor: typeof b.vendor === "string" ? b.vendor.trim().slice(0, 255) : "",
    productType: typeof b.productType === "string" ? b.productType.trim().slice(0, 255) : "",
    tags: strings(b.tags, 60),
    mediaAssetIds: strings(b.mediaAssetIds, CT_DEPLOY_MEDIA_MAX),
    collectionIds: strings(b.collectionIds, 50).filter((id) => /^gid:\/\/shopify\/Collection\/\d+$/.test(id)),
    primaryCollectionId: typeof b.primaryCollectionId === "string" && /^gid:\/\/shopify\/Collection\/\d+$/.test(b.primaryCollectionId) ? b.primaryCollectionId : null,
    shopifyProductId: typeof b.shopifyProductId === "string" && /^gid:\/\/shopify\/Product\/\d+$/.test(b.shopifyProductId) ? b.shopifyProductId : null,
    ...(typeof b.customerPhoi === "boolean" ? { customerPhoi: b.customerPhoi } : {}),
    ...(b.customerNote && typeof b.customerNote === "object" ? { customerNote: normalizeCustomerNote(b.customerNote) } : {}),
    ...(b.customerPhoto && typeof b.customerPhoto === "object" ? { customerPhoto: normalizeCustomerPhoto(b.customerPhoto) } : {}),
    ...(Array.isArray(b.removeShopifyMediaIds) ? { removeShopifyMediaIds: strings(b.removeShopifyMediaIds, 100).filter((id) => /^gid:\/\/shopify\/\w+\/\d+$/.test(id)) } : {}),
  };
}

/** Absolute URL Shopify can download (asset urls may be site-relative /files/…). */
function absoluteUrl(url: string, origin: string): string {
  if (/^https?:\/\//.test(url)) return url;
  const base = (process.env.APP_URL || origin).replace(/\/$/, "");
  return `${base}${url.startsWith("/") ? "" : "/"}${url}`;
}

export async function deploy(s: CtSession, productId: string, raw: unknown, origin: string): Promise<NextResponse> {
  const product = await ownedProduct(s, productId);
  if (!product) return jsonError("Không có quyền deploy sản phẩm này", 403);
  const body = readDeployBody(raw);
  if (!body) return jsonError("Thiếu tên sản phẩm hoặc bảng giá", 400);
  const r = await runDeploy(s, product, body, origin);
  return "error" in r ? jsonError(r.error, r.status) : NextResponse.json(r);
}

/** Deploy a product the caller may edit: the template, then the Shopify product (the page's route and the MCP deploy_product). */
/**
 * Shopify said no (app not installed, scope, rate…): 424, not 502 — Cloudflare's tunnel swaps a 502 body for its own
 * "error code: 502" page, which hid the reason from the deploy page (2026-11-10).
 */
const SHOPIFY_FAILED = 424;

export async function runDeploy(s: CtSession, product: CtProduct, body: CtDeployBody, origin: string): Promise<CtDeployResponse | { error: string; status: number }> {
  const productId = product.id;
  // The product's own store (migration 032), whatever store the user has picked now.
  const store = await storeOfProduct(s.supabase, product).catch(() => null);
  if (!store) return { error: `Không thấy store "${product.store_id ?? ""}" của sản phẩm`, status: 404 };
  if (!shopifyConfigured(store)) return { error: `Store ${store.name} chưa cấu hình app Shopify trên server`, status: 501 };
  // Only a product is sold (migration 031): an artwork is made into one first, on a base product.
  if ((product.kind ?? "artwork") !== "product") return { error: "Đây là artwork — tạo sản phẩm từ artwork (chọn product base) rồi deploy sản phẩm đó", status: 400 };
  // The product's own SKU must be n0x-POD-yyy (lib/sku.ts, asked 2026-11-24) and nobody else's: nothing else goes to Shopify.
  const sku = normalizeSku(product.sku);
  if (!sku) return { error: skuProblem(product.sku) ?? "SKU không hợp lệ", status: 400 };
  const twin = twinProblem(sku, await skuTwins(s, product).catch((e: Error) => [{ id: "", name: e.message }]));
  if (twin) return { error: twin, status: 409 };
  // The base product owns the variants + prices and the product type.
  const base = product.base_product_id ? await loadBaseProduct(s.supabase, product.base_product_id) : null;
  if (base?.config.priceTableId) body = { ...body, priceTableId: base.config.priceTableId };
  if (base && !body.productType) body = { ...body, productType: base.config.productType };
  const table = await loadPriceTable(s, body.priceTableId);
  if (!table) return { error: "Không tìm thấy bảng giá", status: 404 };
  // The base says which variants exist (2026-11-24), the table prices them: a variant without a price never goes up.
  const problems = variantProblems(table.config, base?.config.options);
  if (problems.length) return { error: `Biến thể / bảng giá “${table.name}”: ${problems.join(" ")}`, status: 400 };
  const options = effectiveOptions(table.config, base?.config.options);

  let media: Array<{ asset: CtAsset; url: string }> = [];
  if (body.mediaAssetIds.length) {
    const { data } = await s.supabase.from(CT_TABLES.assets).select("*").eq("product_id", productId).in("id", body.mediaAssetIds).returns<CtAsset[]>();
    const byId = new Map((data ?? []).map((a) => [a.id, a]));
    media = body.mediaAssetIds.map((id) => byId.get(id)).filter((a): a is CtAsset => Boolean(a)).map((asset) => ({ asset, url: absoluteUrl(asset.url, origin) }));
    // The base's size charts go up with the mockups, always after them (asked 2026-11-18). Kept in the Shopify link
    // under "sizechart:<url>" so a deploy again reuses them. Not when no mockup is picked (= keep Shopify's images).
    const charts = base?.config.mockup.sizeCharts ?? [];
    if (media.length) media = [...media, ...charts.map((url, i) => ({ asset: { id: `sizechart:${url}`, name: `Size chart${charts.length > 1 ? ` ${i + 1}` : ""}` } as CtAsset, url }))];
  }

  // 0. The deploy page's "Phôi AI có ảnh khách" tick goes in the product before its template is made.
  if (typeof body.customerPhoi === "boolean" || body.customerNote || body.customerPhoto) {
    const config = {
      ...normalizeProductConfig(product.config),
      ...(typeof body.customerPhoi === "boolean" ? { customerPhoi: body.customerPhoi } : {}),
      ...(body.customerNote ? { customerNote: body.customerNote } : {}),
      ...(body.customerPhoto ? { customerPhoto: body.customerPhoto } : {}),
    };
    const { error: cfgErr } = await s.supabase.from(CT_TABLES.products).update({ config }).eq("id", productId);
    if (cfgErr) return { error: cfgErr.message, status: 500 };
    product = { ...product, config };
  }

  // 1. The storefront template (what the customizer draws).
  const pub = await publishTemplate(s, product, origin);
  if ("error" in pub) return pub;

  // 1b. Nothing for the customer to pick or type: the page is a plain Shopify product (never calls flexi2) and every
  // order carries the one print file (made now from the design's own content).
  let staticPrintUrl: string | null = null;
  if (isStaticTemplate(pub.template)) {
    try {
      staticPrintUrl = await staticPrintFile(s, product);
    } catch (e) {
      console.warn("[ct] static print file", productId, e instanceof Error ? e.message : e);
    }
  }

  // 2. The Shopify product: options + priced variants + metafields + images.
  let result: Awaited<ReturnType<typeof deployToShopify>>;
  try {
    result = await deployToShopify(store, {
      ctProductId: productId,
      link: product.shopify ?? null,
      targetId: body.shopifyProductId ?? null,
      title: body.title,
      sku,
      descriptionHtml: body.descriptionHtml,
      status: body.status,
      vendor: body.vendor,
      productType: body.productType,
      tags: body.tags,
      collectionIds: body.collectionIds,
      primaryCollectionId: body.primaryCollectionId && body.collectionIds.includes(body.primaryCollectionId) ? body.primaryCollectionId : null,
      priceTableId: table.id,
      pricing: table.config,
      options,
      media,
      dropMedia: body.removeShopifyMediaIds ?? [],
      templateVersion: pub.publish.version,
      templateUrl: pub.cdnUrl,
      staticPrintUrl,
      customerNote: normalizeProductConfig(product.config).customerNote,
      customerPhoto: normalizeProductConfig(product.config).customerPhoto,
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Deploy Shopify thất bại";
    return { error: `Đã publish template v${pub.publish.version}, nhưng Shopify lỗi: ${msg}`, status: SHOPIFY_FAILED };
  }

  // What went up is the product's order from now on, the mockups left out are unticked (asked 2026-11-19: the editor's
  // "Ảnh sản phẩm" and the Deploy page show the same order + ticks). Nothing sent = Shopify's images were left alone.
  const patch: { shopify: CtShopifyLink; config?: CtProductConfig } = { shopify: result.link };
  if (body.mediaAssetIds.length) {
    const { data: mocks } = await s.supabase.from(CT_TABLES.assets).select("id, name").eq("product_id", productId).eq("role", "mockup").order("created_at").returns<Array<Pick<CtAsset, "id" | "name">>>();
    // The config as it is now (publishing may have written to it).
    const { data: now } = await s.supabase.from(CT_TABLES.products).select("config").eq("id", productId).single<Pick<CtProduct, "config">>();
    const cfg = normalizeProductConfig(now?.config ?? product.config);
    patch.config = { ...cfg, ...picksAfterDeploy(mocks ?? [], cfg, media.filter((m) => !m.asset.id.startsWith("sizechart:")).map((m) => m.asset.id)) };
  }
  const { data: updated, error } = await s.supabase.from(CT_TABLES.products).update(patch).eq("id", productId).select("*").single<CtProduct>();
  if (error) return { error: missingShopifyColumn(error.message), status: 500 };
  if (normalizeProductConfig(updated?.config).adsPick) getitAfter(productId);
  return { product: updated, publish: pub.publish, shopify: result.link, previewUrl: result.previewUrl, warnings: [...(staticPrintUrl ? ["Sản phẩm không có gì cho khách chọn: trang bán là sản phẩm Shopify thường (không gọi flexi2), mỗi đơn kèm sẵn file in."] : []), ...result.warnings] };
}

function missingShopifyColumn(message: string): string {
  return /shopify/.test(message) && /does not exist|schema cache|Could not find/i.test(message)
    ? `Thiếu migration: chạy supabase/migrations/018_price_tables_deploy.sql (${message})`
    : message;
}

/** Shop + the linked Shopify product as it is now. */
export async function shopifyStatus(s: CtSession, productId: string): Promise<NextResponse> {
  const product = await ownedProduct(s, productId);
  if (!product) return jsonError("Không có quyền xem sản phẩm này", 403);
  const store = await storeOfProduct(s.supabase, product).catch(() => null);
  if (!store) return NextResponse.json({ configured: false, shop: null, product: null, error: `Không thấy store "${product.store_id ?? ""}"` } satisfies CtShopifyInfo);
  try {
    const [info, twins] = await Promise.all([shopifyInfo(store, product.shopify?.productId ?? null), skuTwins(s, product).catch(() => [])]);
    return NextResponse.json({ ...info, skuTwins: twins } satisfies CtShopifyInfo);
  } catch (e) {
    const info: CtShopifyInfo = { configured: shopifyConfigured(store), shop: null, product: null, error: e instanceof Error ? e.message : String(e) };
    return NextResponse.json(info);
  }
}

/**
 * Open the product on the store with a link made now: its own page when it is on sale, else a fresh staff preview
 * (Shopify's preview_key links expire, so a stored one goes 404). Live theme — template flexi2.
 */
export async function shopifyOpen(s: CtSession, productId: string): Promise<NextResponse> {
  const product = await ownedProduct(s, productId);
  if (!product) return jsonError("Không có quyền xem sản phẩm này", 403);
  const gid = product.shopify?.productId;
  if (!gid) return jsonError("Sản phẩm chưa lên Shopify", 404);
  try {
    const [link] = await previewLinks(await storeOfProduct(s.supabase, product), [gid]);
    const url = (link?.status === "ACTIVE" ? link.storeUrl : null) ?? link?.previewUrl ?? link?.storeUrl ?? product.shopify?.url;
    if (!url) return jsonError("Shopify không trả link sản phẩm", SHOPIFY_FAILED);
    return NextResponse.redirect(url, 302);
  } catch (e) {
    return jsonError(e instanceof Error ? e.message : String(e), SHOPIFY_FAILED);
  }
}

export async function shopifyCollections(s: CtSession, store: string | null): Promise<NextResponse> {
  try {
    return NextResponse.json({ collections: await listCollections(await storeFor(s, store)) });
  } catch (e) {
    return jsonError(e instanceof Error ? e.message : String(e), SHOPIFY_FAILED);
  }
}

export async function shopifyCreateCollection(s: CtSession, store: string | null, raw: unknown): Promise<NextResponse> {
  const title = raw && typeof raw === "object" && typeof (raw as { title?: unknown }).title === "string" ? (raw as { title: string }).title.trim().slice(0, 255) : "";
  if (!title) return jsonError("Thiếu tên collection", 400);
  try {
    return NextResponse.json({ collection: await createCollection(await storeFor(s, store), title) }, { status: 201 });
  } catch (e) {
    return jsonError(e instanceof Error ? e.message : String(e), SHOPIFY_FAILED);
  }
}

export async function shopifySearch(s: CtSession, store: string | null, q: string): Promise<NextResponse> {
  try {
    return NextResponse.json({ products: await searchShopifyProducts(await storeFor(s, store), q) });
  } catch (e) {
    return jsonError(e instanceof Error ? e.message : String(e), SHOPIFY_FAILED);
  }
}

// ---------------------------------------------------------------------------
// Public storefront endpoints (no session; CORS open)
// ---------------------------------------------------------------------------

export const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Max-Age": "86400",
  "Access-Control-Expose-Headers": "X-Ct-Backdrop, X-Ct-Cutout",
};

export function publicJson(body: object, status = 200, extra: Record<string, string> = {}): NextResponse {
  return NextResponse.json(body, { status, headers: { ...CORS_HEADERS, ...extra } });
}

export function publicError(message: string, status: number): NextResponse {
  return publicJson({ error: message }, status);
}

/** Storefront texts (shown to customers, so English). */
export const NOT_PUBLISHED = "This product can't be personalized right now.";
export const SERVER_BUSY = "Our server is busy for a moment — please try again.";

/**
 * Latest published template of a product: the template, null = never published, "error" = the database did not
 * answer. Tried 3 times — on 2026-11-27 a busy minute made one read fail and the storefront told a live product's
 * customer "Sản phẩm chưa publish" (the error was read as "no row").
 */
export async function readLatestTemplate(db: CtServiceClient, productId: string): Promise<CtTemplate | null | "error"> {
  for (let attempt = 1; ; attempt++) {
    const { data, error } = await db
      .from(CT_TABLES.templates)
      .select("template")
      .eq("product_id", productId)
      .order("version", { ascending: false })
      .limit(1)
      .maybeSingle<{ template: CtTemplate }>();
    if (!error) return data?.template ?? null;
    console.warn(`[ct] read template ${productId} (try ${attempt}): ${error.message}`);
    if (attempt >= 3) return "error";
    await new Promise((r) => setTimeout(r, 400 * attempt));
  }
}

export function publicPreflight(): NextResponse {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
}

/** Latest (or `?version=N`) published template. */
export async function publicTemplate(productId: string, version: number | null): Promise<NextResponse> {
  const db = ctServiceClient();
  if (!db) return publicError("SUPABASE_SERVICE_ROLE_KEY chưa được cấu hình", 501);
  let q = db.from(CT_TABLES.templates).select("template").eq("product_id", productId);
  q = version ? q.eq("version", version) : q.order("version", { ascending: false }).limit(1);
  const { data, error } = await q.maybeSingle<{ template: CtTemplate }>();
  if (error) return publicError(error.message, 500);
  if (!data) return publicError("Template chưa được publish", 404);
  // Whether a style asks the customer's name is read now (its tick / a [NAME] in its prompt), not frozen at deploy:
  // ticking it reaches the store without deploying the product again (asked 2026-11-11). Names / demos stay as published.
  // (The CDN copy is written again when a style is saved — server/template-cdn.ts.)
  const template = await withLiveAiStyles(db, data.template);
  // Short shared cache: a new Publish reaches the storefront within ~a minute,
  // a pinned version never changes.
  const cache = version ? "public, max-age=31536000, immutable" : "public, max-age=30, s-maxage=30, stale-while-revalidate=300";
  return publicJson(template, 200, { "Cache-Control": cache });
}

/** Customer photo / cart preview upload from the storefront. */
export async function publicUpload(productId: string, form: FormData, ip: string, origin: string | null): Promise<NextResponse> {
  const db = ctServiceClient();
  if (!db) return publicError("SUPABASE_SERVICE_ROLE_KEY chưa được cấu hình", 501);
  if (!originAllowed(origin, "upload")) return publicError("Origin not allowed", 403);
  // Only products that are actually live accept uploads.
  const live = await readLatestTemplate(db, productId);
  if (live === "error") return publicError(SERVER_BUSY, 503);
  if (!live) return publicError(NOT_PUBLISHED, 404);

  const file = form.get("file");
  if (!(file instanceof Blob)) return publicError("Thiếu file", 400);
  if (file.size > CT_CONFIG.publicUploadBytes) return publicError(`File quá lớn (tối đa ${Math.round(CT_CONFIG.publicUploadBytes / 1048576)}MB)`, 413);
  // preview: the cart's flattened picture · print: the full-size print file · photo: a customer photo.
  const k = form.get("kind");
  const kind = k === "preview" || k === "print" ? k : "photo";
  const data = Buffer.from(await file.arrayBuffer());
  const info = readImageInfo(data);
  if (!info) return publicError("File không phải ảnh PNG/JPEG/WebP hợp lệ", 400);
  try {
    const url = await ctUpload(ctPublicUploadPath(productId, kind, info.mime), data, info.mime);
    const printUrl = kind === "preview" ? await takePrintJob(productId, form.get("print"), ip) : undefined;
    const body: CtPublicUploadResponse = { url, ...(printUrl ? { printUrl } : {}) };
    return publicJson(body, 201);
  } catch (e) {
    return publicError(e instanceof Error ? e.message : "Upload thất bại", 500);
  }
}

// ---------------------------------------------------------------------------
// Customer photo: AI style + subject cut-out
// ---------------------------------------------------------------------------

/** Input cap for photo processing — the browser shrinks to ~1600px first. */
const PHOTO_PROCESS_BYTES = 8 * 1024 * 1024;

/**
 * Naive per-instance limiter for the public endpoint: every call can cost an
 * AI request. Serverless instances each keep their own window, so this only
 * blunts bursts; put a real limiter (edge / Upstash) in front for heavy traffic.
 */
const photoHits = new Map<string, number[]>();
const PHOTO_LIMIT = { windowMs: 10 * 60 * 1000, max: 30 };

export function photoRateLimited(ip: string): boolean {
  const now = Date.now();
  const hits = (photoHits.get(ip) ?? []).filter((t) => now - t < PHOTO_LIMIT.windowMs);
  if (hits.length >= PHOTO_LIMIT.max) {
    photoHits.set(ip, hits);
    return true;
  }
  hits.push(now);
  photoHits.set(ip, hits);
  if (photoHits.size > 5000) photoHits.clear();
  return false;
}

export interface PhotoRequest {
  /** The upload; null = none sent (a name-only zone, CtPhotoConfig.input "name" — the caller checks the zone). */
  data: Buffer | null;
  mime: string;
  style: string;
  cutout: boolean;
  regionId: string;
  /** The customer's typed name (a style with params.askName puts it at the end of its prompt). */
  name: string;
  /** A multi-photo zone (CtPhotoConfig.multi): the 2nd, 3rd… uploads (more "file" fields), in order. */
  more: Array<{ data: Buffer; mime: string }>;
}

export async function readPhotoRequest(form: FormData): Promise<PhotoRequest | string> {
  const files: Blob[] = form.getAll("file").flatMap((f) => (typeof f === "string" ? [] : [f as Blob]));
  const file = files[0] ?? null;
  const name = cleanCustomerName(form.get("name"));
  // No file: only a typed name (a name-only zone draws it with its AI style).
  if (!(file instanceof Blob)) {
    if (!name) return "Thiếu file";
    return { data: null, mime: "", style: String(form.get("style") ?? "original"), cutout: form.get("cutout") === "1", regionId: String(form.get("region") ?? ""), name, more: [] };
  }
  if (files.length > CT_PHOTO_MULTI_MAX) return `Tối đa ${CT_PHOTO_MULTI_MAX} ảnh`;
  const read: Array<{ data: Buffer; mime: string }> = [];
  for (const f of files) {
    if (f.size > PHOTO_PROCESS_BYTES) return "Ảnh quá lớn (tối đa 8MB)";
    const buf = Buffer.from(await f.arrayBuffer());
    const info = readImageInfo(buf);
    if (!info) return "File không phải ảnh PNG/JPEG/WebP hợp lệ";
    read.push({ data: buf, mime: info.mime });
  }
  const [{ data, mime }, ...more] = read;
  return {
    more,
    data,
    mime,
    style: String(form.get("style") ?? "original"),
    cutout: form.get("cutout") === "1",
    regionId: String(form.get("region") ?? ""),
    name,
  };
}

/** The upload as the AI job's picture; null = a name-only request. */
export function requestImage(req: PhotoRequest): { data: Buffer; mime: string } | null {
  return req.data ? { data: req.data, mime: req.mime } : null;
}

/** The AI job of a request: the photo, a multi-photo zone's other uploads after it, the style, the name. */
export function requestJob(req: PhotoRequest, style: CtPhotoStyleRef, aiStyle?: CtAiStyle): PhotoJob {
  return { image: requestImage(req), ...(req.more.length ? { more: req.more } : {}), style, cutout: req.cutout, aiStyle, name: req.name };
}

/**
 * A request without a photo is only for a name-only zone (CtPhotoConfig.input "name") with an AI style; one with a
 * photo only for an upload zone. Returns the error to answer, or null when the request fits the zone.
 */
export function photoInputError(req: PhotoRequest, cfg: Pick<CtPhotoConfig, "input" | "multi" | "maxPhotos" | "exactPhotos">): string | null {
  const nameOnly = cfg.input === "name";
  // Exactly N photos (CtPhotoConfig.exactPhotos): fewer are refused, in English (the customer reads it).
  if (!nameOnly && req.data && cfg.multi && cfg.exactPhotos && 1 + req.more.length !== photoLimit(cfg)) return `Please upload exactly ${photoLimit(cfg)} photos`;
  // Several photos only for a multi-photo zone, never more than it takes.
  if (req.more.length && 1 + req.more.length > photoLimit(cfg)) return photoLimit(cfg) === 1 ? "Vùng này chỉ nhận 1 ảnh" : `Vùng này nhận tối đa ${photoLimit(cfg)} ảnh`;
  if (nameOnly && req.data) return "Vùng này chỉ nhận tên, không nhận ảnh";
  if (!nameOnly && !req.data) return "Thiếu file";
  if (nameOnly && !req.name) return "Please enter a name";
  if (nameOnly && !isAiStyleRef(req.style)) return "Vùng chỉ nhập tên cần một style AI";
  return null;
}

/**
 * The image goes back as raw bytes; X-Ct-Backdrop says what is left to key out, X-Ct-Cutout "0" that the picture
 * is kept whole (an AI style with "Remove background" unticked): the browser skips its edge fade + trim.
 */
function imageResponse(out: PhotoResult, headers: Record<string, string>, cut = true): NextResponse {
  return new NextResponse(new Uint8Array(out.image.data), {
    status: 200,
    headers: { ...headers, "Content-Type": out.image.mime, "Cache-Control": "no-store", ...(out.backdrop ? { "X-Ct-Backdrop": out.backdrop } : {}), ...(cut ? {} : { "X-Ct-Cutout": "0" }) },
  });
}

/** Run the job (cached results come back without re-running, see server/photo-cache.ts). */
async function photoResponse(req: PhotoRequest, headers: Record<string, string>, aiStyle?: CtAiStyle): Promise<NextResponse> {
  if (!isPhotoStyleRef(req.style)) return NextResponse.json({ error: "Style không hợp lệ" }, { status: 400, headers });
  try {
    const job = requestJob(req, req.style, aiStyle);
    return imageResponse(await processPhoto(job), headers, jobCutsOut(job));
  } catch (e) {
    const status = e instanceof PhotoConfigError ? 501 : 502;
    return NextResponse.json({ error: e instanceof Error ? e.message : "Xử lý ảnh thất bại" }, { status, headers });
  }
}

/**
 * Storefront: only styles the published zone actually offers. For an AI style
 * the request carries nothing but the photo and the ref — prompt, model and
 * params come from ct_ai_styles (see server/ai-styles.ts for the abuse guards).
 */
export async function publicPhoto(productId: string, form: FormData, ip: string, origin: string | null): Promise<NextResponse> {
  const db = ctServiceClient();
  if (!db) return publicError("SUPABASE_SERVICE_ROLE_KEY chưa được cấu hình", 501);
  if (!originAllowed(origin, "photo")) return publicError("Origin not allowed", 403);
  if (photoRateLimited(ip)) return publicError("Too many requests — please wait a few minutes.", 429);
  const parsed = await readPhotoRequest(form);
  if (typeof parsed === "string") return publicError(parsed, 400);

  const tpl = await readLatestTemplate(db, productId);
  if (tpl === "error") return publicError(SERVER_BUSY, 503);
  if (!tpl) return publicError(NOT_PUBLISHED, 404);
  const data = { template: tpl };
  const region = data.template.regions.find((r) => r.id === parsed.regionId);
  if (!region || region.kind !== "photo") return publicError("Vùng ảnh không tồn tại", 400);
  const cfg = normalizeRegion(region).config.photo;
  const style = parsed.style;
  if (!isPhotoStyleRef(style) || !cfg.styles.includes(style)) return publicError("Style không được bật cho vùng này", 400);
  if (parsed.cutout && !cfg.cutout) return publicError("Vùng này không bật tách nền", 400);
  const wrong = photoInputError(parsed, cfg);
  if (wrong) return publicError(wrong, 400);
  if (!isAiStyleRef(style)) return photoResponse(parsed, CORS_HEADERS);

  if (!aiStylesConfigured()) return publicError("AI styles are not configured (CPA_API_KEY)", 501);
  const aiStyle = await loadAiStyle(db, style);
  if (!aiStyle) return publicError("This style is no longer available", 410);
  const job = requestJob(parsed, style as CtAiStyleRef, aiStyle);
  // Same photo + same style version = already paid for: served from the cache, not counted.
  const hit = await cachedAiResult(job);
  const startLog = () =>
    startPhotoLog(db, { id: crypto.randomUUID(), origin, productId, styleId: aiStyle.id, styleName: aiStyle.name, photos: parsed.data ? 1 + parsed.more.length : 0, cached: !!hit });
  if (hit) {
    startLog().done(null);
    return imageResponse(hit, CORS_HEADERS, jobCutsOut(job));
  }
  const quota = await takeAiQuota(ip);
  if (quota === "ip") return publicError("Daily limit reached for AI styles — please try again tomorrow.", 429);
  if (quota === "total") return publicError("AI styles are busy right now — please try again later.", 429);
  if (quota === "unavailable") return publicError("AI styles unavailable (spend cap not configured — run migration 003)", 503);
  // A timeout / dropped connection is tried once more; a drawing that still fails is given back (2026-11-27).
  const log = startLog();
  try {
    const out = await log.run(() => withOneRetry("public photo", () => processPhoto(job)));
    log.done(null);
    return imageResponse(out, CORS_HEADERS, jobCutsOut(job));
  } catch (e) {
    log.failed(e);
    await refundAiQuota(ip);
    const status = e instanceof PhotoConfigError ? 501 : 502;
    return NextResponse.json({ error: e instanceof Error ? e.message : "Xử lý ảnh thất bại" }, { status, headers: CORS_HEADERS });
  }
}

/** Editor "try a customer photo" — any style (the library is global), owner of the product or an admin. */
export async function editorPhoto(s: CtSession, productId: string, form: FormData): Promise<NextResponse> {
  if (!(await ownedProduct(s, productId))) return jsonError("Không có quyền sửa sản phẩm này", 403);
  const parsed = await readPhotoRequest(form);
  if (typeof parsed === "string") return jsonError(parsed, 400);
  const style = parsed.style;
  // The editor's test of a name-only zone sends a name and no photo: only an AI style can draw it.
  if (!parsed.data && !isAiStyleRef(style)) return jsonError("Vùng chỉ nhập tên cần một style AI", 400);
  if (!isAiStyleRef(style)) return photoResponse(parsed, {});
  const aiStyle = await loadAiStyle(s.supabase, style);
  if (!aiStyle) return jsonError("Style AI không tồn tại (hoặc chưa chạy migration 003)", 404);
  return photoResponse(parsed, {}, aiStyle);
}

/** Editor "Xuất file in": print files + cut path for the product's material (owner or admin). */
export async function editorPrintPack(s: CtSession, productId: string, form: FormData): Promise<NextResponse> {
  if (!(await ownedProduct(s, productId))) return jsonError("Không có quyền sửa sản phẩm này", 403);
  const parsed = readPrintPackForm(form);
  if (typeof parsed === "string") return jsonError(parsed, 400);
  return printPack(parsed);
}

/**
 * POST cron/cleanup — delete cached photo results older than CT_CACHE_TTL_HOURS.
 * Called hourly by scripts/cleanup-cache.sh with `Authorization: Bearer $CT_CRON_SECRET`.
 * Customer uploads for orders (customize-tool-orders/…) are never touched.
 */
export async function cronCleanup(authorization: string | null): Promise<NextResponse> {
  const secret = process.env.CT_CRON_SECRET;
  if (!secret) return jsonError("CT_CRON_SECRET chưa được cấu hình", 503);
  if (authorization !== `Bearer ${secret}`) return jsonError("Unauthorized", 401);
  try {
    return NextResponse.json(await sweepPhotoCache());
  } catch (e) {
    return jsonError(e instanceof Error ? e.message : "Cleanup thất bại", 500);
  }
}

export function photoCapabilitiesResponse(): NextResponse {
  return NextResponse.json(photoCapabilities());
}

// ---------------------------------------------------------------------------
// Assets
// ---------------------------------------------------------------------------

export interface InsertAssetArgs {
  productId: string;
  role: CtAssetRole;
  parentId: string | null;
  generationId: string | null;
  name: string;
  data: Buffer;
  meta: CtAssetMeta;
}

export async function insertAsset(s: CtSession, a: InsertAssetArgs): Promise<CtAsset> {
  return insertAssetAs(s.supabase, s.user.id, a);
}

/** insertAsset for a caller without a session (the @flexiprint MCP writes with the service key for `userId`). */
export async function insertAssetAs(db: CtSession["supabase"] | CtServiceClient, userId: string, a: InsertAssetArgs): Promise<CtAsset> {
  const info = readImageInfo(a.data);
  if (!info) throw new Error("File không phải ảnh PNG/JPEG/WebP hợp lệ");
  const path = ctStoragePath(userId, a.productId, a.role, info.mime);
  const url = await ctUpload(path, a.data, info.mime);

  // New items go to the end of their list.
  let countQuery = db
    .from(CT_TABLES.assets)
    .select("id", { count: "exact", head: true })
    .eq("product_id", a.productId)
    .eq("role", a.role);
  if (a.parentId) countQuery = countQuery.eq("parent_id", a.parentId);
  const { count } = await countQuery;

  const { data, error } = await db
    .from(CT_TABLES.assets)
    .insert({
      user_id: userId,
      product_id: a.productId,
      role: a.role,
      parent_id: a.role === "variant" ? a.parentId : null,
      generation_id: a.generationId,
      name: a.name,
      url,
      storage_path: path,
      width: info.width,
      height: info.height,
      mime: info.mime,
      meta: a.meta,
      sort_order: count ?? 0,
    })
    .select("*")
    .single<CtAsset>();
  if (error) {
    await ctRemove([path]);
    throw new Error(error.message);
  }
  return data;
}

export async function uploadAsset(s: CtSession, productId: string, form: FormData): Promise<NextResponse> {
  const product = await ownedProduct(s, productId);
  if (!product) return jsonError("Không có quyền sửa sản phẩm này", 403);

  const file = form.get("file");
  if (!(file instanceof Blob)) return jsonError("Thiếu file", 400);
  if (file.size > CT_CONFIG.maxUploadBytes) return jsonError("File quá lớn", 413);
  const role = String(form.get("role") ?? "") as CtAssetRole;
  if (!ROLES.includes(role)) return jsonError("role không hợp lệ", 400);
  const parentId = (form.get("parent_id") as string | null) || null;
  if (role === "variant" && !parentId) return jsonError("Variant cần parent_id (sub object)", 400);
  const name = String(form.get("name") ?? (file instanceof File ? file.name : "")).replace(/\.[a-z0-9]+$/i, "");
  let meta: CtAssetMeta = {};
  const rawMeta = form.get("meta");
  if (typeof rawMeta === "string" && rawMeta) {
    try {
      meta = JSON.parse(rawMeta) as CtAssetMeta;
    } catch {
      return jsonError("meta không phải JSON", 400);
    }
  }

  try {
    const asset = await insertAsset(s, {
      productId,
      role,
      parentId,
      generationId: null,
      name,
      data: Buffer.from(await file.arrayBuffer()),
      meta,
    });
    // First main asset becomes the product's main automatically.
    if (role === "main" && !product.main_asset_id) {
      await s.supabase.from(CT_TABLES.products).update({ main_asset_id: asset.id }).eq("id", productId);
    }
    return NextResponse.json({ asset }, { status: 201 });
  } catch (e) {
    return jsonError(e instanceof Error ? e.message : "Upload thất bại", 500);
  }
}

export async function updateAsset(s: CtSession, assetId: string, body: CtUpdateAssetBody): Promise<NextResponse> {
  const { data: cur } = await s.supabase.from(CT_TABLES.assets).select("*").eq("id", assetId).maybeSingle<CtAsset>();
  // Admins edit anyone's asset.
  if (!cur || (cur.user_id !== s.user.id && !(await isAdmin(s)))) return jsonError("Không có quyền sửa asset này", 403);
  const patch: CtUpdateAssetBody = {};
  if (typeof body.name === "string") patch.name = body.name;
  if (typeof body.sort_order === "number") patch.sort_order = body.sort_order;
  if (body.meta) patch.meta = { ...cur.meta, ...body.meta };
  if (body.parent_id !== undefined && body.parent_id !== cur.parent_id) {
    // Moving an option between groups: variants only, onto a sub of the same product (or both in the library).
    if (cur.role !== "variant" || !body.parent_id) return jsonError("Chỉ version mới đổi được nhóm", 400);
    const { data: parent } = await s.supabase.from(CT_TABLES.assets).select("id, role, product_id").eq("id", body.parent_id).maybeSingle<Pick<CtAsset, "id" | "role" | "product_id">>();
    if (!parent || parent.role !== "sub" || parent.product_id !== cur.product_id) return jsonError("Nhóm đích không hợp lệ", 400);
    patch.parent_id = body.parent_id;
  }
  const { data, error } = await s.supabase.from(CT_TABLES.assets).update(patch).eq("id", assetId).select("*").maybeSingle<CtAsset>();
  if (error) return jsonError(error.message, 500);
  if (!data) return jsonError("Không có quyền sửa asset này", 403);
  return NextResponse.json({ asset: data });
}

/**
 * Swap an asset's image in place (e.g. after background removal) so every
 * foreign key pointing at it — region items, variants, main_asset_id — stays valid.
 */
export async function replaceAssetFile(s: CtSession, assetId: string, form: FormData): Promise<NextResponse> {
  const { data: asset } = await s.supabase.from(CT_TABLES.assets).select("*").eq("id", assetId).maybeSingle<CtAsset>();
  if (!asset) return jsonError("Không tìm thấy asset", 404);
  if (asset.user_id !== s.user.id && !(await isAdmin(s))) return jsonError("Không có quyền sửa asset này", 403);
  const file = form.get("file");
  if (!(file instanceof Blob)) return jsonError("Thiếu file", 400);
  if (file.size > CT_CONFIG.maxUploadBytes) return jsonError("File quá lớn", 413);
  const data = Buffer.from(await file.arrayBuffer());
  const info = readImageInfo(data);
  if (!info) return jsonError("File không phải ảnh PNG/JPEG/WebP hợp lệ", 400);
  try {
    const path = asset.product_id
      ? ctStoragePath(s.user.id, asset.product_id, asset.role, info.mime)
      : ctLibraryPath(s.user.id, asset.category_id, asset.role, info.mime);
    const url = await ctUpload(path, data, info.mime);
    const { data: updated, error } = await s.supabase
      .from(CT_TABLES.assets)
      .update({ url, storage_path: path, width: info.width, height: info.height, mime: info.mime })
      .eq("id", assetId)
      .select("*")
      .single<CtAsset>();
    if (error) {
      await ctRemove([path]);
      return jsonError(error.message, 500);
    }
    await ctRemove([asset.storage_path]);
    return NextResponse.json({ asset: updated });
  } catch (e) {
    return jsonError(e instanceof Error ? e.message : "Upload thất bại", 500);
  }
}

export async function deleteAsset(s: CtSession, assetId: string): Promise<NextResponse> {
  const { data: asset } = await s.supabase.from(CT_TABLES.assets).select("*").eq("id", assetId).maybeSingle<CtAsset>();
  if (!asset) return jsonError("Không tìm thấy asset", 404);
  // Library cliparts: refused while a product still uses them.
  if (asset.product_id === null) return deleteClipart(s, assetId);
  if (asset.user_id !== s.user.id && !(await isAdmin(s))) return jsonError("Không có quyền xoá asset này", 403);
  // A picture of an artwork that products made from it still use (server/artwork-link.ts): they keep the old design.
  if (asset.role !== "mockup") {
    const { data: users } = await s.supabase
      .from(CT_TABLES.products)
      .select("name,config")
      .eq("config->artworkLink->>artworkId", asset.product_id)
      .returns<Array<Pick<CtProduct, "name" | "config">>>();
    const using = (users ?? []).filter((p) => normalizeProductConfig(p.config).artworkLink?.assetIds.includes(assetId));
    if (using.length) return jsonError(`Ảnh này đang dùng ở ${using.length} sản phẩm làm từ artwork (${using.map((p) => p.name).slice(0, 3).join(", ")}) — cập nhật các sản phẩm đó lên bản artwork mới trước khi xoá`, 409);
  }
  // Variants cascade in the DB; collect their files first.
  const { data: children } = await s.supabase.from(CT_TABLES.assets).select("storage_path").eq("parent_id", assetId);
  const { error } = await s.supabase.from(CT_TABLES.assets).delete().eq("id", assetId);
  if (error) return jsonError(error.message, 500);
  // A mockup is also listed as a job of the product (server/product-mockups.ts — a bộ nhân vật's step 4 shows those):
  // it goes with the picture, or step 4 keeps showing a mockup deleted in the editor.
  if (asset.role === "mockup" && asset.product_id)
    await (ctServiceClient() ?? s.supabase).from(CT_TABLES.packImages).delete().eq("name", `mockup:${asset.product_id}`).eq("url", asset.url);
  await ctRemove([asset.storage_path, ...(children ?? []).map((c: { storage_path: string }) => c.storage_path)]);
  return new NextResponse(null, { status: 204 });
}

// ---------------------------------------------------------------------------
// AI generation
// ---------------------------------------------------------------------------

export function aiProviders(): NextResponse {
  return NextResponse.json({ providers: listProviders() });
}
