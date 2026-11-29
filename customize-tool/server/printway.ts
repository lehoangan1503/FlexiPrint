/**
 * Printway's public catalog (asked 2026-11-29: "thêm nhà cung cấp này vào phần import product base"). The website
 * printway.io reads an open JSON API with no account — only a real browser User-Agent (a bare one gets 403):
 *   GET  v1/product-type/home/catalog                 → every product (≈1170): _id, name, slug, productCode,
 *                                                       displayPrice {US|VN|…}, mockupUrls, option [{label, values}]
 *   GET  v1/product-type/home/detail-product?slug=    → description + guideLine (HTML; Lark Drive links of the
 *                                                       templates / mockups), location [{locationId, code, suppliers}]
 *   POST v1/product-type/home/get-price-variant       → the variants of one location + supplier ({} = all of them) with
 *                                                       3 price tiers (VIP1 ≥ VIP2 ≥ VIP3)
 * What it does NOT give without a seller token (API v3, Bearer): the order SKU, weight, print area px, where the
 * artwork sits on a photo. The khuôn / mockup files sit in a Lark folder that needs a browser guest session → kept as
 * links on the base ("làm khuôn tay").
 */

const API = "https://apis.printway.io/v1";
const HEADERS: Record<string, string> = {
  "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
  accept: "application/json",
  origin: "https://printway.io",
  referer: "https://printway.io/",
  language: "en",
  // Without it the POST calls answer 403 (the GETs don't care).
  "x-requested-with": "en",
};

export interface PwOptionValue {
  name: string;
  hex?: string | null;
}

export interface PwOption {
  label: string;
  values: PwOptionValue[];
}

export interface PwCatalogItem {
  _id: string;
  name: string;
  slug: string;
  productCode: string;
  displayPrice: Record<string, number> | null;
  mockupUrls: string[] | null;
  option: PwOption[] | null;
}

export interface PwLocation {
  locationId: string;
  code: string;
  name?: string;
  default?: boolean;
  suppliers: Array<{ _id: string; default?: boolean }>;
}

export interface PwDetail extends PwCatalogItem {
  description: string | null;
  guideLine: string | null;
  templateArtworksUrl: string | null;
  location: PwLocation[] | null;
}

export interface PwVariant {
  variantName: string;
  price: Array<{ tier: string; price: number }>;
  variant: Array<{ label: string; value: PwOptionValue }>;
}

interface PwAnswer<T> {
  success: boolean;
  message?: string;
  data: T;
}

async function call<T>(path: string, init?: { body: object }): Promise<T> {
  const res = await fetch(`${API}/${path}`, {
    method: init ? "POST" : "GET",
    headers: init ? { ...HEADERS, "content-type": "application/json" } : HEADERS,
    ...(init ? { body: JSON.stringify(init.body) } : {}),
    signal: AbortSignal.timeout(45_000),
  });
  if (!res.ok) throw new Error(`Printway: HTTP ${res.status}`);
  const body = (await res.json()) as PwAnswer<T>;
  if (!body.success) throw new Error(`Printway: ${body.message ?? "lỗi"}`);
  return body.data;
}

/** The whole catalog comes in one call (≈2 MB): kept 30 min, searched here. */
let cache: { at: number; list: PwCatalogItem[] } | null = null;

async function catalog(): Promise<PwCatalogItem[]> {
  if (cache && Date.now() - cache.at < 30 * 60_000) return cache.list;
  const list = await call<PwCatalogItem[]>("product-type/home/catalog");
  cache = { at: Date.now(), list };
  return list;
}

export async function printwaySearch(q: string, page: number, perPage: number): Promise<{ total: number; list: PwCatalogItem[] }> {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const hits = (await catalog()).filter((p) => words.every((w) => `${p.name} ${p.productCode}`.toLowerCase().includes(w)));
  return { total: hits.length, list: hits.slice((page - 1) * perPage, page * perPage) };
}

/** One product by its code (productCode) with its detail. */
export async function printwayProduct(code: string): Promise<PwDetail> {
  const item = (await catalog()).find((p) => p.productCode.toUpperCase() === code.toUpperCase());
  if (!item) throw new Error(`Printway không có sản phẩm ${code}`);
  return call<PwDetail>(`product-type/home/detail-product?slug=${encodeURIComponent(item.slug)}`);
}

/** The location the product ships from by default (else the first) and its default supplier. */
export function printwayLocation(p: PwDetail): { location: PwLocation; supplier: { _id: string; default: boolean } } | null {
  const locs = p.location ?? [];
  const location = locs.find((l) => l.default) ?? locs[0];
  const sup = location?.suppliers.find((s) => s.default) ?? location?.suppliers[0];
  return location && sup ? { location, supplier: { _id: sup._id, default: !!sup.default } } : null;
}

export async function printwayVariants(p: PwDetail): Promise<{ code: string | null; variants: PwVariant[] }> {
  const at = printwayLocation(p);
  if (!at) return { code: null, variants: [] };
  const variants = await call<PwVariant[]>("product-type/home/get-price-variant", {
    body: { optionsChoose: {}, productTypeId: p._id, locationChoose: at.location.locationId, chooseSupplier: at.supplier },
  });
  return { code: at.location.code, variants: variants ?? [] };
}

/** Lark Drive folders (templates + mockups) linked from the print guideline, + the artwork zip when there is one. */
export function printwayLinks(p: PwDetail): Array<{ label: string; url: string }> {
  const urls = [...new Set([...(p.guideLine ?? "").matchAll(/href="(https:\/\/[^"]*larksuite\.com\/[^"]+)"/g)].map((m) => m[1].replace(/&amp;/g, "&")))];
  const out = urls.map((url, i) => ({ label: `Printway: khuôn + mockup (Lark${urls.length > 1 ? ` ${i + 1}` : ""})`, url }));
  if (p.templateArtworksUrl && /^https:\/\//.test(p.templateArtworksUrl)) out.push({ label: "Printway: file template (zip)", url: encodeURI(decodeURI(p.templateArtworksUrl)) });
  return out;
}
