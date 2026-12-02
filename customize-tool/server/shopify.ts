/**
 * Shopify Admin API (GraphQL) — Deploy sản phẩm.
 *
 * Several stores (migration 032, server/stores.ts): every call names the store (ShopifyStore). Auth: that store's
 * Dev Dashboard app client credentials (env SHOPIFY_<ID>_CLIENT_ID / _CLIENT_SECRET, server/stores.ts storeCredentials)
 * are exchanged for a 24 h token, cached in memory per store. Scopes in use: write_products
 * (product, variants, metafields, media). Publishing to the Online Store channel needs read/write_publications —
 * without them a deploy warns instead.
 *
 * Deploy = one `productSet` (synchronous): title / description / status, the price table's options + one variant
 * per cell (price = the pack's total), metafields customize_tool.product_id + customize_tool.pricing (read by
 * flexi2-product.liquid), template suffix "flexi2" and the chosen mockups as product images. Run again, it
 * updates the same product: variants are matched by option values so their ids (and carts) survive.
 */

import type {
  CtAsset,
  CtCustomerNote,
  CtCustomerPhoto,
  CtShopifyCollection,
  CtShopifyCollectionRule,
  CtBaseOption,
  CtPriceTableConfig,
  CtShopifyInfo,
  CtShopifyLink,
  CtShopifyProductSummary,
  CtShopifyStatus,
  CtStore,
} from "../types";
import { sameCollection } from "../lib/collections";
import { cellOptionValues, priceCells, shopifyOptions, shopifyPricing } from "../lib/pricing";
import { autoTags, manualTags, mergeTags } from "../lib/auto-tags";
import { shopifyHandle, variantSku } from "../lib/sku";
import { CT_DEFAULT_STORE, storeCredentials } from "./stores";

const API_VERSION = () => process.env.SHOPIFY_API_VERSION || "2026-07";

/** The store a call goes to (CtStore, server/stores.ts). */
export type ShopifyStore = Pick<CtStore, "id" | "name" | "shopDomain">;

/** Optional: a theme the product links open in (preview_theme_id) — SHOPIFY_<ID>_PREVIEW_THEME_ID. Unset since
 * 2026-11-03 — links open the live theme, which carries the flexi2 template. */
const previewTheme = (st: ShopifyStore) =>
  process.env[`SHOPIFY_${st.id.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_PREVIEW_THEME_ID`] || (st.id === CT_DEFAULT_STORE ? process.env.SHOPIFY_PREVIEW_THEME_ID : "") || "";

/** The theme template the deployed product uses (templates/product.flexi2.json → section flexi2-product, on the live theme — scripts/push-theme.mjs). */
export const CT_SHOPIFY_TEMPLATE_SUFFIX = "flexi2";
export const CT_METAFIELD_NS = "customize_tool";

export function shopifyConfigured(st: ShopifyStore): boolean {
  return Boolean(st.shopDomain && storeCredentials(st.id));
}

export class ShopifyError extends Error {}

/** Errors of the connection itself: the request never reached Shopify, so sending it again is safe. */
const CONNECT_ERRORS = new Set(["ETIMEDOUT", "ECONNREFUSED", "ECONNRESET", "ENETUNREACH", "EHOSTUNREACH", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT"]);

function connectError(e: unknown): boolean {
  const cause = (e as { cause?: { code?: string; errors?: Array<{ code?: string }> } }).cause;
  return Boolean(cause && (CONNECT_ERRORS.has(cause.code ?? "") || cause.errors?.some((x) => CONNECT_ERRORS.has(x.code ?? ""))));
}

/**
 * fetch with up to 4 tries when the connection fails (flexi2's route to Shopify drops connects now and then —
 * "fetch failed" on a deploy, 2026-10-30). A request that reached Shopify is never sent twice.
 */
async function shopifyFetch(url: string, init: RequestInit): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fetch(url, { ...init, signal: AbortSignal.timeout(90_000) });
    } catch (e) {
      if (attempt >= 4 || !connectError(e)) throw new ShopifyError(`Không kết nối được Shopify (${e instanceof Error ? e.message : String(e)})`);
      await new Promise((r) => setTimeout(r, 1500 * attempt));
    }
  }
}

/** One token per store. */
const tokens = new Map<string, { value: string; until: number }>();

async function accessToken(st: ShopifyStore): Promise<string> {
  const have = tokens.get(st.id);
  if (have && have.until > Date.now()) return have.value;
  const cred = storeCredentials(st.id);
  if (!st.shopDomain || !cred) {
    const k = st.id.toUpperCase().replace(/[^A-Z0-9]/g, "_");
    throw new ShopifyError(`Store ${st.name} chưa cấu hình app Shopify trên server (SHOPIFY_${k}_CLIENT_ID / SHOPIFY_${k}_CLIENT_SECRET)`);
  }
  const res = await shopifyFetch(`https://${st.shopDomain}/admin/oauth/access_token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams({ grant_type: "client_credentials", client_id: cred.clientId, client_secret: cred.clientSecret }),
  });
  const body = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: string; error_description?: string };
  if (!res.ok || !body.access_token) {
    const why = body.error === "app_not_installed" ? `app chưa được cài trên store ${st.name} (${st.shopDomain})` : (body.error_description ?? `HTTP ${res.status}`);
    throw new ShopifyError(`Shopify từ chối đăng nhập app: ${why}`);
  }
  // Renewed 10 minutes early.
  const token = { value: body.access_token, until: Date.now() + Math.max(60, (body.expires_in ?? 3600) - 600) * 1000 };
  tokens.set(st.id, token);
  return token.value;
}

interface GqlError {
  message: string;
  extensions?: { code?: string };
}

interface UserError {
  field?: string[] | null;
  message: string;
  code?: string | null;
}

async function gql<T>(st: ShopifyStore, query: string, variables: Record<string, unknown> = {}): Promise<T> {
  const res = await shopifyFetch(`https://${st.shopDomain}/admin/api/${API_VERSION()}/graphql.json`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": await accessToken(st) },
    body: JSON.stringify({ query, variables }),
  });
  if (res.status === 401) tokens.delete(st.id);
  const body = (await res.json().catch(() => ({}))) as { data?: T; errors?: GqlError[] | string };
  if (!res.ok || body.errors) {
    const msg = Array.isArray(body.errors) ? body.errors.map((e) => e.message).join("; ") : (body.errors ?? `HTTP ${res.status}`);
    throw new ShopifyError(`Shopify: ${msg}`);
  }
  if (!body.data) throw new ShopifyError("Shopify: không có dữ liệu");
  return body.data;
}

function userErrors(list: UserError[] | undefined): void {
  if (list?.length) throw new ShopifyError(`Shopify: ${list.map((e) => (e.field?.length ? `${e.field.join(".")}: ${e.message}` : e.message)).join("; ")}`);
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

const PRODUCT_FIELDS = `
  id title handle status descriptionHtml vendor productType tags onlineStoreUrl onlineStorePreviewUrl
  options { name values }
  variantsCount { count }
  featuredMedia { preview { image { url } } }
  ctId: metafield(namespace: "${CT_METAFIELD_NS}", key: "product_id") { value }
  crumb: metafield(namespace: "${CT_METAFIELD_NS}", key: "breadcrumb_collection") { value }
  collections(first: 50) { nodes { id title handle } }
`;

interface ProductNode {
  id: string;
  title: string;
  handle: string;
  status: CtShopifyStatus;
  descriptionHtml: string;
  vendor: string;
  productType: string;
  tags: string[];
  onlineStoreUrl: string | null;
  onlineStorePreviewUrl: string | null;
  options: Array<{ name: string; values: string[] }>;
  variantsCount: { count: number } | null;
  featuredMedia: { preview: { image: { url: string } | null } | null } | null;
  media: { nodes: Array<{ id: string; preview: { image: { url: string } | null } | null }> } | null;
  ctId: { value: string } | null;
  crumb: { value: string } | null;
  collections: { nodes: CtShopifyCollection[] };
}

function summary(p: ProductNode): CtShopifyProductSummary {
  return {
    id: p.id,
    title: p.title,
    handle: p.handle,
    status: p.status,
    descriptionHtml: p.descriptionHtml,
    vendor: p.vendor,
    productType: p.productType,
    tags: p.tags,
    storeUrl: p.onlineStoreUrl ?? p.onlineStorePreviewUrl ?? null,
    options: p.options,
    variantsCount: p.variantsCount?.count ?? 0,
    imageUrl: p.featuredMedia?.preview?.image?.url ?? null,
    media: (p.media?.nodes ?? []).map((m) => ({ id: m.id, url: m.preview?.image?.url ?? null })),
    ctProductId: p.ctId?.value ?? null,
    collectionIds: p.collections.nodes.map((c) => c.id),
    primaryCollectionId: p.crumb?.value ?? null,
  };
}

export async function shopifyInfo(st: ShopifyStore, productGid: string | null): Promise<CtShopifyInfo> {
  if (!shopifyConfigured(st)) return { configured: false, shop: null, product: null };
  const data = await gql<{
    shop: { name: string; myshopifyDomain: string; currencyCode: string; currencyFormats: { moneyFormat: string } };
    product: ProductNode | null;
  }>(
    st,
    `query($id: ID!, $has: Boolean!) {
      shop { name myshopifyDomain currencyCode currencyFormats { moneyFormat } }
      product(id: $id) @include(if: $has) { ${PRODUCT_FIELDS} media(first: 100) { nodes { id preview { image { url } } } } }
    }`,
    { id: productGid ?? "gid://shopify/Product/0", has: Boolean(productGid) },
  );
  return {
    configured: true,
    shop: { name: data.shop.name, domain: data.shop.myshopifyDomain, currency: data.shop.currencyCode, moneyFormat: data.shop.currencyFormats.moneyFormat },
    product: data.product ? summary(data.product) : null,
  };
}

export async function searchShopifyProducts(st: ShopifyStore, q: string): Promise<CtShopifyProductSummary[]> {
  const clean = q.replace(/["\\]/g, " ").trim();
  const data = await gql<{ products: { nodes: ProductNode[] } }>(
    st,
    `query($q: String) { products(first: 20, query: $q, sortKey: UPDATED_AT, reverse: true) { nodes { ${PRODUCT_FIELDS} } } }`,
    { q: clean ? `title:*${clean}* OR handle:*${clean}*` : null },
  );
  return data.products.nodes.map(summary);
}

// ---------------------------------------------------------------------------
// Deploy
// ---------------------------------------------------------------------------

export interface ShopifyDeployInput {
  ctProductId: string;
  link: CtShopifyLink | null;
  /** Deploy onto this product (gid) — else the linked one, else a new product. */
  targetId: string | null;
  title: string;
  /** The product's SKU (ct_products.sku, lib/sku.ts); each variant adds its size / pack (variantSku), the handle ends with it (shopifyHandle). */
  sku: string;
  descriptionHtml: string;
  status: CtShopifyStatus;
  vendor: string;
  productType: string;
  tags: string[];
  priceTableId: string;
  pricing: CtPriceTableConfig;
  /** The variants' options (lib/pricing effectiveOptions: the base's, else the table's) — the pack comes after. */
  options: CtBaseOption[];
  /** Custom collections the product is in; `primaryCollectionId` = the one the breadcrumb shows. */
  collectionIds: string[];
  primaryCollectionId: string | null;
  /** Product images, in order (absolute URLs Shopify can fetch). */
  media: Array<{ asset: CtAsset; url: string }>;
  /** Shopify media ids not made by FlexiPrint (added by hand on Shopify) to take off; the others stay after ours. */
  dropMedia?: string[];
  templateVersion: number;
  /** The template's CDN copy (server/template-cdn.ts) → metafield customize_tool.template_url; null = removed. */
  templateUrl: string | null;
  /** Static product (nothing to customize, lib/option-audit isStaticTemplate): its print file; null = customizable. */
  staticPrintUrl: string | null;
  /** The customer note box (metafield customize_tool.customer_note, read by flexi2-product.liquid); off = removed. */
  customerNote?: CtCustomerNote;
  /** The customer photo button (metafield customize_tool.customer_photo, read by flexi2-product.liquid); off = removed. */
  customerPhoto?: CtCustomerPhoto;
}

interface ExistingProduct {
  id: string;
  handle: string;
  variants: { nodes: Array<{ id: string; selectedOptions: Array<{ name: string; value: string }> }> };
  media: { nodes: Array<{ id: string }> };
}

const DEFAULT_OPTION = { name: "Title", value: "Default Title" };

function variantKey(options: Array<{ name: string; value: string }>): string {
  return options
    .map((o) => `${o.name.toLowerCase()}=${o.value.toLowerCase()}`)
    .sort()
    .join("|");
}

export async function deployToShopify(st: ShopifyStore, input: ShopifyDeployInput): Promise<{ link: CtShopifyLink; warnings: string[]; previewUrl: string | null }> {
  const warnings: string[] = [];
  const targetId = input.targetId ?? input.link?.productId ?? null;
  let existing: ExistingProduct | null = null;
  if (targetId) {
    const data = await gql<{ product: ExistingProduct | null }>(
      st,
      `query($id: ID!) { product(id: $id) {
        id handle
        variants(first: 250) { nodes { id selectedOptions { name value } } }
        media(first: 100) { nodes { id } }
      } }`,
      { id: targetId },
    );
    existing = data.product;
    if (!existing) {
      if (input.targetId) throw new ShopifyError("Không tìm thấy sản phẩm Shopify đã chọn (đã bị xoá?)");
      warnings.push("Sản phẩm Shopify cũ không còn — đã tạo sản phẩm mới.");
    }
  }

  // Options (the base's, then the pack) + one variant per combination.
  const cfg = input.pricing;
  const opts = shopifyOptions(cfg, input.options);
  const productOptions: Array<{ name: string; position: number; values: Array<{ name: string }> }> = opts.map((o, i) => ({ name: o.name, position: i + 1, values: o.values.map((v) => ({ name: v })) }));
  if (!productOptions.length) productOptions.push({ name: DEFAULT_OPTION.name, position: 1, values: [{ name: DEFAULT_OPTION.value }] });

  const oldVariants = new Map((existing?.variants.nodes ?? []).map((v) => [variantKey(v.selectedOptions), v.id]));
  const cells = priceCells(cfg, input.options);
  if (cells.some((c) => c.missing)) throw new ShopifyError("Bảng giá thiếu giá cho một số biến thể");
  const variants = cells.map((cell, i) => {
    const values: Array<{ name: string; value: string }> = cellOptionValues(cfg, input.options, cell);
    if (!values.length) values.push(DEFAULT_OPTION);
    const id = oldVariants.get(variantKey(values));
    return {
      ...(id ? { id } : {}),
      position: i + 1,
      optionValues: values.map((v) => ({ optionName: v.name, name: v.value })),
      price: cell.price.toFixed(2),
      compareAtPrice: cell.compareAt !== null ? cell.compareAt.toFixed(2) : null,
      // Made to order: never "sold out".
      inventoryPolicy: "CONTINUE",
      inventoryItem: { tracked: false, requiresShipping: true, sku: variantSku(input.sku, values.filter((v) => v !== DEFAULT_OPTION).map((v) => v.value)) },
      taxable: true,
    };
  });

  // Product images: the chosen mockups (re-used by id when already uploaded), then whatever else the product has.
  const known = input.link?.media ?? {};
  const liveMedia = new Set((existing?.media.nodes ?? []).map((m) => m.id));
  const ours = new Set(Object.values(known));
  const files = input.media.map(({ asset, url }) => {
    const id = known[asset.id];
    return id && liveMedia.has(id) ? { id } : { originalSource: url, alt: asset.name || input.title, contentType: "IMAGE" };
  });
  const drop = new Set(input.dropMedia ?? []);
  const foreign = (existing?.media.nodes ?? []).filter((m) => !ours.has(m.id) && !drop.has(m.id)).map((m) => ({ id: m.id }));
  const manageMedia = input.media.length > 0 || Object.keys(known).length > 0 || drop.size > 0;

  // Collections: a manual one takes the product; a smart one gets it through the tags / type its rules ask.
  const all = input.collectionIds.length ? await listCollections(st) : [];
  const picked = all.filter((c) => input.collectionIds.includes(c.id));
  // Auto tags (lib/auto-tags.ts, asked 2026-11-26): SKU, staff code, col_<handle> per collection; last deploy's stale ones off.
  const auto = autoTags(input.sku, picked.map((c) => c.handle));
  const tags = mergeTags(manualTags(input.tags, input.link?.autoTags), auto);
  const needs = smartNeeds(picked, { tags, productType: input.productType, vendor: input.vendor });
  // Tags a smart collection's rules made us add are ours too: taken off when the collection is (asked 2026-11-26).
  const have = new Set(tags.map((t) => t.toLowerCase()));
  const ourTags = [...auto, ...needs.tags.filter((t) => !have.has(t.toLowerCase()))];
  if (needs.unmet.length) warnings.push(`Chưa vào được collection tự động: ${needs.unmet.join(", ")} (luật của nó không gắn tự động được).`);

  // The handle = the title's + the SKU at the end (asked 2026-11-24); a changed one redirects from the old (links in ads keep working).
  const handle = shopifyHandle(input.title, input.sku);
  const productInput = {
    title: input.title,
    handle,
    ...(existing && existing.handle !== handle ? { redirectNewHandle: true } : {}),
    descriptionHtml: input.descriptionHtml,
    status: input.status,
    vendor: needs.vendor,
    productType: needs.productType,
    tags: needs.tags,
    templateSuffix: CT_SHOPIFY_TEMPLATE_SUFFIX,
    productOptions,
    variants,
    metafields: [
      { namespace: CT_METAFIELD_NS, key: "product_id", type: "single_line_text_field", value: input.ctProductId },
      { namespace: CT_METAFIELD_NS, key: "pricing", type: "json", value: JSON.stringify(shopifyPricing(cfg, input.options)) },
      // The collection flexi2-product.liquid shows in the breadcrumb (Home › Ornaments › product).
      ...(input.primaryCollectionId ? [{ namespace: CT_METAFIELD_NS, key: "breadcrumb_collection", type: "collection_reference", value: input.primaryCollectionId }] : []),
      // The storefront loads the template from the CDN (fast in the US), flexi2 when this is missing.
      ...(input.templateUrl ? [{ namespace: CT_METAFIELD_NS, key: "template_url", type: "single_line_text_field", value: input.templateUrl }] : []),
      // Static: flexi2-product.liquid shows a plain product (no flexi2 call) and adds the print file to every order.
      ...(input.staticPrintUrl
        ? [
            { namespace: CT_METAFIELD_NS, key: "static", type: "boolean", value: "true" },
            { namespace: CT_METAFIELD_NS, key: "print_url", type: "single_line_text_field", value: input.staticPrintUrl },
          ]
        : []),
      // The customer note box under the options (asked 2026-11-20): what the customer types goes in the order line.
      ...(input.customerNote?.enabled
        ? [
            {
              namespace: CT_METAFIELD_NS,
              key: "customer_note",
              type: "json",
              value: JSON.stringify({ label: input.customerNote.label, placeholder: input.customerNote.placeholder, required: input.customerNote.required, max: input.customerNote.maxChars }),
            },
          ]
        : []),
      // The customer photo button (asked 2026-11-30): uploaded as is, its link goes in the order line.
      ...(input.customerPhoto?.enabled
        ? [{ namespace: CT_METAFIELD_NS, key: "customer_photo", type: "json", value: JSON.stringify({ label: input.customerPhoto.label, required: input.customerPhoto.required, max: input.customerPhoto.maxPhotos || 1, exact: input.customerPhoto.exact === true }) }]
        : []),
    ],
    collections: picked.filter((c) => !c.smart).map((c) => c.id),
    ...(manageMedia ? { files: [...files, ...foreign] } : {}),
  };

  const data = await gql<{
    productSet: {
      product: {
        id: string;
        handle: string;
        title: string;
        status: CtShopifyStatus;
        onlineStoreUrl: string | null;
        onlineStorePreviewUrl: string | null;
        media: { nodes: Array<{ id: string }> };
      } | null;
      userErrors: UserError[];
    };
  }>(
    st,
    `mutation($input: ProductSetInput!, $identifier: ProductSetIdentifiers) {
      productSet(input: $input, identifier: $identifier, synchronous: true) {
        product { id handle title status onlineStoreUrl onlineStorePreviewUrl media(first: 100) { nodes { id } } }
        userErrors { field message code }
      }
    }`,
    { input: productInput, identifier: existing ? { id: existing.id } : null },
  );
  userErrors(data.productSet.userErrors);
  const p = data.productSet.product;
  if (!p) throw new ShopifyError("Shopify không trả về sản phẩm");

  if (!input.templateUrl && existing) await setTemplateUrlMetafield(st, p.id, null).catch(() => undefined);
  if (!input.staticPrintUrl && existing) {
    await gql<{ metafieldsDelete: { userErrors: UserError[] } }>(
      st,
      `mutation($m: [MetafieldIdentifierInput!]!) { metafieldsDelete(metafields: $m) { userErrors { field message } } }`,
      { m: ["static", "print_url"].map((key) => ({ ownerId: p.id, namespace: CT_METAFIELD_NS, key })) },
    ).catch(() => undefined);
  }

  if (!input.primaryCollectionId && existing) {
    await gql<{ metafieldsDelete: { userErrors: UserError[] } }>(
      st,
      `mutation($m: [MetafieldIdentifierInput!]!) { metafieldsDelete(metafields: $m) { userErrors { field message } } }`,
      { m: [{ ownerId: p.id, namespace: CT_METAFIELD_NS, key: "breadcrumb_collection" }] },
    ).catch(() => undefined);
  }

  if (!input.customerPhoto?.enabled && existing) {
    await gql<{ metafieldsDelete: { userErrors: UserError[] } }>(
      st,
      `mutation($m: [MetafieldIdentifierInput!]!) { metafieldsDelete(metafields: $m) { userErrors { field message } } }`,
      { m: [{ ownerId: p.id, namespace: CT_METAFIELD_NS, key: "customer_photo" }] },
    ).catch(() => undefined);
  }

  if (!input.customerNote?.enabled && existing) {
    await gql<{ metafieldsDelete: { userErrors: UserError[] } }>(
      st,
      `mutation($m: [MetafieldIdentifierInput!]!) { metafieldsDelete(metafields: $m) { userErrors { field message } } }`,
      { m: [{ ownerId: p.id, namespace: CT_METAFIELD_NS, key: "customer_note" }] },
    ).catch(() => undefined);
  }

  // Media come back in the order they were sent: ours first.
  const media: Record<string, string> = {};
  if (manageMedia) input.media.forEach(({ asset }, i) => {
    const node = p.media.nodes[i];
    if (node) media[asset.id] = node.id;
  });
  if (manageMedia && p.media.nodes.length < input.media.length) warnings.push("Một số ảnh chưa lên Shopify (URL ảnh không tải được từ Shopify?).");

  if (p.status === "ACTIVE" && !p.onlineStoreUrl) {
    const published = await publishToOnlineStore(st, p.id).catch((e: unknown) => (e instanceof Error ? e.message : String(e)));
    if (published !== true) {
      warnings.push(
        `Chưa tự bật kênh Online Store (${published}). Nếu sản phẩm chưa hiện trên store: Shopify admin → sản phẩm → Sales channels → Online Store, hoặc cấp thêm scope read_publications + write_publications cho app.`,
      );
    }
  }

  const numericId = p.id.split("/").pop() ?? "";
  const shopDomain = st.shopDomain;
  const theme = previewTheme(st);
  return {
    warnings,
    // Staff preview (passes the store password, works for a draft; expires) — not stored.
    previewUrl: themePreview(st, p.onlineStorePreviewUrl),
    link: {
      productId: p.id,
      handle: p.handle,
      title: p.title,
      status: p.status,
      priceTableId: input.priceTableId,
      media,
      deployedAt: new Date().toISOString(),
      templateVersion: input.templateVersion,
      autoTags: ourTags,
      url: `${p.onlineStoreUrl ?? `https://${shopDomain}/products/${p.handle}`}${theme ? `?preview_theme_id=${theme}` : ""}`,
      adminUrl: `https://admin.shopify.com/store/${shopDomain.replace(/\.myshopify\.com$/, "")}/products/${numericId}`,
    },
  };
}

/**
 * The preview link opened in the draft theme. Shopify's own link (…shopifypreview.com/products_preview?preview_key=…)
 * always renders the live theme; the same path on the shop's domain with _sc=1&preview_theme_id=… renders the given
 * one, draft product included (verified 2026-10-30).
 */
function themePreview(st: ShopifyStore, url: string | null): string | null {
  const theme = previewTheme(st);
  if (!url || !theme) return url;
  const u = new URL(url);
  u.protocol = "https:";
  u.host = st.shopDomain;
  u.searchParams.set("_ab", "0");
  u.searchParams.set("_fd", "0");
  u.searchParams.set("_sc", "1");
  u.searchParams.set("preview_theme_id", theme);
  return u.toString();
}

/** A deployed product as it is on Shopify now, with a fresh preview link (draft theme). */
export interface ShopifyPreview {
  id: string;
  title: string;
  status: CtShopifyStatus;
  /** Staff preview in the draft theme — temporary: it expires after a while, a new call gives the valid one. */
  previewUrl: string | null;
  /** The product's own page (a published product), in the draft theme. */
  storeUrl: string | null;
}

/** Fresh preview links of these Shopify products (missing ones left out). */
export async function previewLinks(st: ShopifyStore, productGids: string[]): Promise<ShopifyPreview[]> {
  if (!productGids.length) return [];
  const data = await gql<{ nodes: Array<{ id: string; title: string; status: CtShopifyStatus; onlineStoreUrl: string | null; onlineStorePreviewUrl: string | null } | null> }>(
    st,
    `query($ids: [ID!]!) { nodes(ids: $ids) { ... on Product { id title status onlineStoreUrl onlineStorePreviewUrl } } }`,
    { ids: productGids },
  );
  const t = previewTheme(st);
  const theme = t ? `?preview_theme_id=${t}` : "";
  return data.nodes
    .filter((n): n is NonNullable<typeof n> => Boolean(n?.id))
    .map((n) => ({ id: n.id, title: n.title, status: n.status, previewUrl: themePreview(st, n.onlineStorePreviewUrl), storeUrl: n.onlineStoreUrl ? `${n.onlineStoreUrl}${theme}` : null }));
}

/** Publish on the Online Store channel. true, or why not (missing scope…). */
/**
 * customize_tool.template_url of a Shopify product: the template's CDN copy (server/template-cdn.ts); null removes it
 * (flexi2-product.liquid then loads the template from flexi2).
 */
export async function setTemplateUrlMetafield(st: ShopifyStore, productGid: string, url: string | null): Promise<void> {
  if (url) {
    const r = await gql<{ metafieldsSet: { userErrors: UserError[] } }>(
      st,
      `mutation($m: [MetafieldsSetInput!]!) { metafieldsSet(metafields: $m) { userErrors { field message } } }`,
      { m: [{ ownerId: productGid, namespace: CT_METAFIELD_NS, key: "template_url", type: "single_line_text_field", value: url }] },
    );
    userErrors(r.metafieldsSet.userErrors);
  } else {
    await gql<{ metafieldsDelete: { userErrors: UserError[] } }>(
      st,
      `mutation($m: [MetafieldIdentifierInput!]!) { metafieldsDelete(metafields: $m) { userErrors { field message } } }`,
      { m: [{ ownerId: productGid, namespace: CT_METAFIELD_NS, key: "template_url" }] },
    );
  }
}

async function publishToOnlineStore(st: ShopifyStore, productId: string): Promise<true | string> {
  const pubs = await gql<{ publications: { nodes: Array<{ id: string; name: string; catalog: { title: string } | null }> } }>(
    st,
    `{ publications(first: 20) { nodes { id name catalog { title } } } }`,
  );
  const store = pubs.publications.nodes.find((n) => /online store/i.test(n.name) || /online store/i.test(n.catalog?.title ?? ""));
  if (!store) return "không thấy kênh Online Store";
  const res = await gql<{ publishablePublish: { userErrors: UserError[] } }>(
    st,
    `mutation($id: ID!, $input: [PublicationInput!]!) { publishablePublish(id: $id, input: $input) { userErrors { field message } } }`,
    { id: productId, input: [{ publicationId: store.id }] },
  );
  userErrors(res.publishablePublish.userErrors);
  return true;
}

// ---------------------------------------------------------------------------
// Collections
// ---------------------------------------------------------------------------

interface CollectionNode {
  id: string;
  title: string;
  handle: string;
  ruleSet: { appliedDisjunctively: boolean; rules: CtShopifyCollectionRule[] } | null;
}

const COLLECTION_FIELDS = "id title handle ruleSet { appliedDisjunctively rules { column relation condition } }";

const collectionOf = (c: CollectionNode): CtShopifyCollection => ({
  id: c.id,
  title: c.title,
  handle: c.handle,
  smart: c.ruleSet !== null,
  rules: c.ruleSet?.rules ?? [],
  disjunctive: c.ruleSet?.appliedDisjunctively ?? false,
});

/** Every collection, with a smart one's rules (it is joined by them, not by hand). */
export async function listCollections(st: ShopifyStore): Promise<CtShopifyCollection[]> {
  const out: CtShopifyCollection[] = [];
  let after: string | null = null;
  for (let page = 0; page < 10; page++) {
    const data: { collections: { nodes: CollectionNode[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } } = await gql(
      st,
      `query($after: String) { collections(first: 250, after: $after, sortKey: TITLE) { nodes { ${COLLECTION_FIELDS} } pageInfo { hasNextPage endCursor } } }`,
      { after },
    );
    out.push(...data.collections.nodes.map(collectionOf));
    if (!data.collections.pageInfo.hasNextPage) break;
    after = data.collections.pageInfo.endCursor;
  }
  return out;
}

/** A collection with that title — the one already there when there is one (no twins, 2026-10-30). */
export async function createCollection(st: ShopifyStore, title: string): Promise<CtShopifyCollection> {
  const same = sameCollection(await listCollections(st), title);
  if (same) return same;
  const data = await gql<{ collectionCreate: { collection: CollectionNode | null; userErrors: UserError[] } }>(
    st,
    `mutation($input: CollectionInput!) { collectionCreate(input: $input) { collection { ${COLLECTION_FIELDS} } userErrors { field message } } }`,
    { input: { title } },
  );
  userErrors(data.collectionCreate.userErrors);
  const c = data.collectionCreate.collection;
  if (!c) throw new ShopifyError("Shopify không tạo được collection");
  // A new collection is not on the Online Store until published; the breadcrumb link still works for staff.
  return collectionOf(c);
}

/**
 * What a product needs to be in these smart collections: the tags and product type their rules ask. Any-rule
 * collections are met by one rule (a tag first), all-rule ones by every EQUALS rule; other rules are named.
 */
function smartNeeds(collections: CtShopifyCollection[], have: { tags: string[]; productType: string; vendor: string }): { tags: string[]; productType: string; vendor: string; unmet: string[] } {
  const tags = [...have.tags];
  let productType = have.productType;
  let vendor = have.vendor;
  const unmet: string[] = [];
  const holds = (r: CtShopifyCollectionRule) =>
    r.relation === "EQUALS" &&
    ((r.column === "TAG" && tags.some((t) => t.toLowerCase() === r.condition.toLowerCase())) || (r.column === "TYPE" && productType === r.condition) || (r.column === "VENDOR" && vendor === r.condition));
  const meet = (r: CtShopifyCollectionRule): boolean => {
    if (r.relation !== "EQUALS") return false;
    if (r.column === "TAG") tags.push(r.condition);
    else if (r.column === "TYPE" && !productType) productType = r.condition;
    else if (r.column === "VENDOR" && !vendor) vendor = r.condition;
    else return false;
    return true;
  };
  for (const c of collections) {
    if (!c.smart) continue;
    if (c.disjunctive) {
      if (c.rules.some(holds)) continue;
      const pick = c.rules.find((r) => r.column === "TAG" && r.relation === "EQUALS") ?? c.rules.find((r) => r.relation === "EQUALS");
      if (!pick || !meet(pick)) unmet.push(c.title);
    } else {
      for (const r of c.rules) if (!holds(r) && !meet(r) && r.relation === "EQUALS") unmet.push(`${c.title} (${r.column} = ${r.condition})`);
    }
  }
  return { tags: [...new Set(tags)], productType, vendor, unmet };
}

// ---------------------------------------------------------------------------
// Status / delete (MCP, asked 2026-11-20: every step from base to Shopify can be added, changed, removed)
// ---------------------------------------------------------------------------

/** Set the Shopify product's status (ACTIVE on sale, DRAFT hidden, ARCHIVED put away). */
export async function setShopifyStatus(st: ShopifyStore, productGid: string, status: "ACTIVE" | "DRAFT" | "ARCHIVED"): Promise<void> {
  const data = await gql<{ productUpdate: { userErrors: UserError[] } }>(
    st,
    `mutation($p: ProductUpdateInput!) { productUpdate(product: $p) { userErrors { field message } } }`,
    { p: { id: productGid, status } },
  );
  userErrors(data.productUpdate.userErrors);
}

/** Delete the Shopify product for good (orders keep their lines). A product already gone counts as deleted. */
export async function deleteShopifyProduct(st: ShopifyStore, productGid: string): Promise<void> {
  const data = await gql<{ productDelete: { deletedProductId: string | null; userErrors: UserError[] } }>(
    st,
    `mutation($i: ProductDeleteInput!) { productDelete(input: $i) { deletedProductId userErrors { field message } } }`,
    { i: { id: productGid } },
  );
  const errs = data.productDelete.userErrors.filter((e) => !/not exist|not found/i.test(e.message));
  userErrors(errs);
}
