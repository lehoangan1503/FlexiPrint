/**
 * One catch-all dispatcher for the whole API, so the host needs a single
 * route shim (src/app/api/customize-tool/[...path]/route.ts):
 *
 *   GET    ai/providers
 *   GET    products?q=&kind=artwork|product&store=id|all   (default: the user's current store)
 *   GET    print-templates               → { templates }   khuôn in (server/print-templates.ts)
 *   POST   print-templates               { name, kind, spec }
 *   PATCH  print-templates/:id           { name?, kind?, spec? }
 *   DELETE print-templates/:id
 *   POST   print-templates/images        multipart file → { url, width, height }
 *   POST   print-templates/ai            CtPrintAiRequest → CtPrintAiResult  khuôn drawn by AI (server/print-khuon.ts)
 *   POST   print-templates/:id/blanks    multipart file → { template }  a phôi of the khuôn (server/print-blanks.ts)
 *   POST   print-templates/:id/blanks/ai → { template }  a phôi drawn by AI
 *   POST   base-products/:id/clone       CtCloneBaseBody → { base }   a copy of the base (server/base-products.ts)
 *   POST   products/:id/clone            CtCloneProductBody → { product }   a copy of a product (server/artwork-link.ts)
 *   GET|POST base-products/:id/republish  CtBaseStoreState | CtBaseRepublishResult — products whose store preview is old, published again (server/base-republish.ts)
 *   POST   base-products/:id/scenes      → { scene }     an AI background of the base's preview (server/base-scenes.ts)
 *   POST   base-products/:id/assembly    { swap?, off? } → { base, note, reapplied }   sewn print sheet (server/base-assembly.ts)
 *   POST|GET base-products/:id/scenes/auto → CtBaseScenesAuto  the 3 ready backgrounds (+ phôi) in the background
 *   POST   products/from-template        { templateId, name } → { product }   (server/print-products.ts)
 *   POST   products                      { name }
 *   GET    products/:id                  → CtProductBundle
 *   GET    products/:id/neighbors        → { older, newer }  the product before / after it in the list (editor ‹ ›)
 *   PATCH  products/:id                  CtUpdateProductBody
 *   PUT    products/:id/heart            { on } → { hearted, hearts }   the caller's heart (migration 044); GET products?hearted=1 = hearted by anyone, hearted=mine = only theirs
 *   DELETE products/:id
 *   PUT    products/:id/design           CtSaveDesignBody
 *   POST   products/:id/publish          → snapshot into ct_templates (Shopify)
 *   POST   products/:id/deploy/auto      {} → CtAutoDeployResult: deploy with what the product has, or what it lacks (server/auto-deploy.ts)
 *   POST   products/:id/deploy           CtDeployBody → publish + Shopify product with the price table's variants (server/shopify.ts)
 *   GET    products/:id/shopify          → CtShopifyInfo (shop + the linked Shopify product now)
 *   GET    products/:id/shopify/open     → 302 to the product on the store, link made now (page when on sale, else a fresh preview)
 *   GET    stores                        → CtStoreList (Shopify stores + the user's current one, server/stores.ts)
 *   PUT    stores/current                { id } — the /dashboard store switch
 *   PUT    list-owners                   { owners: uuid[] } — the list's "Người đăng" filter (migration 038)
 *   GET    shopify/products?q=&store=    → { products } Shopify products to deploy onto
 *   GET    shopify/collections?store= · POST {title}  → collections (deploy page badges; the starred one = breadcrumb)
 *   GET    price-tables · POST CtPriceTableBody · PATCH :id · DELETE :id   bảng giá (server/price-tables.ts)
 *   GET    base-products · POST CtBaseProductBody · GET/PATCH/DELETE :id   product base (server/base-products.ts)
 *   GET|POST studios · GET|PATCH|DELETE studios/:id · POST studios/:id/shots · PATCH|DELETE studios/:id/shots/:shot
 *   PUT    base-products/:id/studios     { studio_ids } — Studio 3D (server/studios.ts, migration 045)
 *   POST   studios/:id/moves/plan|render  camera move by words → frames | video job (server/studio-videos.ts)
 *   GET studios/:id/versions · POST studios/:id/versions/:n/restore · POST studios/upload (multipart .blend) · POST studios/design
 *   POST studios/:id/redesign — versions + the studio agent (server/studio-versions.ts, migration 051)
 *   POST   studios/:id/shots/:shot/render · GET render-jobs[?shot|product] · GET render-jobs/:id · POST render-jobs/:id/cancel
 *   POST   render-jobs/:id/relight|repaste|adopt|dismiss   Studio 3D trials on the product page (server/studio-mockups.ts)
 *   render-worker/*                     Bearer CT_RENDER_WORKER_TOKEN: claim, jobs/:id/beat|files|done|fail (server/render-jobs.ts)
 *   GET    base-import/catalog?provider=&q=&page= · POST base-import/import · GET/POST base-import/teeinblue
 *   POST   base-import/refresh { baseId }
 *                                         import a product base from Printbelle / Merchize (server/base-import.ts)
 *   POST   products/artwork              CtCreateArtworkBody → { product } a hand-made artwork (server/print-products.ts)
 *   POST   products/:id/assets           multipart: file, role, parent_id?, name?, meta?
 *   PATCH  assets/:id                    CtUpdateAssetBody
 *   DELETE assets/:id
 *   PUT    assets/:id/file              multipart: file  (replace image, keep id)
 *
 * Public (no session, CORS *) — used by the Shopify section:
 *   GET    public/templates/:productId[?version=N]   → CtTemplate
 *   POST   public/uploads/:productId     multipart: file, kind=photo|preview|print
 *   POST   public/photo/:productId       multipart: file, region, style, cutout=0|1 → processed image bytes
 *   POST   public/tasks/:productId       multipart: file, region, style, cutout, mainId, selection → 202 { task } (server/photo-tasks.ts)
 *   GET    public/tasks/:taskId          → { task: CtPhotoTask }
 *   POST   public/tasks/:taskId/phoi     { mainId, transform, selection, optionId } → { task } (the phôi again for that design)
 *   GET    photo-log?from=&to=&site=&status=&limit= → { rows, stats } how long each customer picture took (server/photo-log.ts)
 *   GET    public/quota/:productId       → { limit, left } AI drawings the customer has left today (multi-photo popup)
 *   (public/photo + public/tasks take several "file" fields for a multi-photo zone, CtPhotoConfig.multi — images 1..N)
 *   POST   products/:id/photo-multi      { on, max?, layer?, exact? } several photos in one photo zone (MCP set_photo_multi)
 *   POST   products/:id/photo-fade       { on, layer? } a photo zone's cropped-edge fade on / off (MCP set_photo_fade)
 *
 * Jobs (server/jobs.ts) — any POST sent with ?async=1 that runs longer than a few seconds answers 202 CtJobPending:
 *   GET    jobs/:id · public/jobs/:id    202 while it runs, then the POST's own response
 *
 * MCP (session cookie, or Bearer CT_AGENT_TOKEN for the @flexiprint agent):
 *   POST   mcp                           flexiprint-mcp, JSON-RPC 2.0 (server/mcp): Bearer CT_AGENT_TOKEN (agent) | cookie
 *
 * Cron (Bearer CT_CRON_SECRET, no session):
 *   POST   cron/cleanup                  delete cached photo results older than 24 h
 *   POST   cron/getit                    every "Chạy ads" product of GETIT_STORE → its GetIt card (server/getit-sync.ts)
 *   POST   cron/template-cdn             every deployed product's template copied to the CDN + its Shopify metafield (server/template-cdn.ts)
 *
 * Editor photo tools:
 *   GET    ai/photo                      → { ai, cutout, aiStyles } capabilities
 *   GET    ai/agent-status               → CtAgentStatus (the @flexiprint agent on agent_ide: configured / online)
 *   GET    ai/agent-tasks?kind=&collection= → { tasks } latest tasks of a kind (content: a product's, char: a bộ nhân vật's)
 *   POST   ai/agent-tasks                {kind: content|char|mockup, input: CtAgentTaskInput} → CtAgentTask, sent to agent_ide (server/agent/tasks.ts)
 *   GET    ai/agent-tasks/:id            → CtAgentTask (progress, then result in the built-in LLM's shape)
 *   POST   ai/agent-tasks/:id/answer     {question_id, choices, text} — answer the agent's question (ask_user)
 *   POST   ai/agent-tasks/:id/inject     {text, attachments, tab, section} — "Gửi chen" while the agent works (server/agent/inbox.ts)
 *   POST   ai/agent-tasks/:id/cancel
 *   POST   products/:id/photo            multipart: file, style, cutout=0|1 → processed image bytes
 *   POST   products/:id/print-pack       multipart: file (flat design), main?, material, dpi? → zip (services/material-render)
 *   GET    products/:id/artworks         → the product's folder + its artworks (server/artworks.ts)
 *   POST   products/:id/artworks         multipart: file, versionId?, hash?, name?, selection → { artwork }
 *   POST   products/:id/artworks/prune   { versionIds } — artworks of removed versions are deleted
 *   GET    products/:id/mockups          → { jobs } AI mockups being made / made (server/product-mockups.ts)
 *   POST   products/:id/mockups          multipart: print, scenes (JSON), text (the box, kept on the product) → front mockup on the phôi + AI scenes
 *   DELETE products/:id/mockups/failed  → { removed } drops the failed AI mockup cards (photos and running jobs stay)
 *   POST   products/:id/mockups/blocks  {blocks: [{prompt, refs}]} → {product}: the product's own mockup prompts, pictures per prompt ([] = its base's)
 *   POST   products/:id/mockups/prompt   {} → {product}: drops the product's own mockup scenes (back to its base's)
 *   POST   products/:id/mockups/base-refs {refs: string[] | null} → {product}: the base's reference pictures for this product only (null = the base's own)
 *   POST   products/:id/mockups/auto     {} → the same, made on the server from the design's content + the product's own prompts (bulk)
 *   POST   products/:id/mockups/samples  { regionId, items: [{ style, name }] } → { samples } a different sample person / pet per
 *                                        item, styled like the zone (server/mockup-samples.ts) — the random custom mockups
 *   POST   products/:id/blank            {} → AI phôi trơn from the product's khuôn in → { product } (config.scene)
 *
 * AI photo-style library (global; owner or admin edits, see server/ai-styles.ts):
 *   GET    ai-styles                     → { styles: CtAiStyle[], admin }
 *   POST   ai-styles                     CtAiStyleBody
 *   PATCH  ai-styles/:id                 CtAiStyleBody
 *   DELETE ai-styles/:id                 → 204
 *   POST   ai-styles/refs                [form: file…] → { urls } style reference pictures (≤ 4)
 *   POST   ai-styles/:id/demo            [form: sample] → { style } with params.demoUrl (the style on a sample photo)
 *
 * Font library (ct_settings 'fonts'; server/fonts.ts) · artworks of every product (server/artworks.ts):
 *   GET    fonts                         → { fonts, admin }
 *   POST   fonts                         multipart file (.ttf/.otf/.woff), name? → { font }
 *   DELETE fonts/:id
 *   GET    artworks?product=             → { artworks: CtArtworkRow[] }
 *
 * Clipart library (global, migration 006; see server/library.ts):
 *   GET    library/categories            → { categories, uncategorized, admin }
 *   POST   library/categories            CtCategoryBody
 *   PATCH  library/categories/:id        CtCategoryBody
 *   DELETE library/categories/:id        409 while it holds cliparts / sub-categories
 *   GET    library/cliparts?category=<id|none>&q=   → { cliparts } (origins + members + renditions)
 *   POST   library/cliparts              multipart: file, category_id?, parent_id?, rendition=1?, name?, spec?, tags?, source?, meta?
 *   PATCH  library/cliparts/:id          CtUpdateClipartBody
 *   DELETE library/cliparts/:id[?force=1] 409 while a product uses it; force = take it out of those products, then delete
 *   POST   library/cliparts/:id/replace  { with, keep_renditions? } — products using it switch to clipart `with`, then it is deleted
 *                                       (keep_renditions: its vật liệu versions move to `with` too, to be made again)
 *   GET    library/cliparts/:id/usage    → { usage: CtClipartUsage[] }
 *   GET    library/cliparts/:id/materials → { cliparts } its vật liệu, their đa sắc, vật liệu of its đa sắc
 *   POST   assets/:id/promote            { category_id } — move a product clipart into the library
 *   POST   products/:id/mains            { asset_id } — use a library main as a version
 *   DELETE products/:id/mains/:assetId
 *   GET    library/packs                 → { packs, admin }  mockup packs (server/mockup-packs.ts)
 *   POST   library/packs                 CtMockupPackBody
 *   PATCH  library/packs/:id             CtMockupPackBody
 *   DELETE library/packs/:id
 *   POST   library/packs/images          multipart file → { url, width, height }
 *   GET    library/pack-images?q=&scope= → { images }  thư viện ảnh mockup (server/pack-images.ts)
 *   POST   library/pack-images           multipart file, name → { image }
 *   GET    library/pack-images/:id       → { image }
 *   DELETE library/pack-images/:id
 *   GET    presets?kind=                 → { presets, admin }  (material presets name vật liệu versions; read-only)
 *
 *   *      char/projects/*               v2 bộ nhân vật (brief → master → layers → products), server/char/projects.ts
 */

import { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { r2RewriteUrls } from "./r2";
import type {
  CtAiStyleBody,
  CtCategoryBody,
  CtCreateProductBody,
  CtMockupPackBody,
  CtSaveDesignBody,
  CtUpdateAssetBody,
  CtUpdateClipartBody,
  CtUpdateProductBody,
} from "../types";
import { ctServiceClient, ctSession, type CtSession } from "./supabase";
import * as h from "./handlers";
import { clientIp } from "./public-guard";
import * as versions from "./studio-versions";
import * as st from "./ai-styles";
import * as lib from "./library";
import * as printTpl from "./print-templates";
import { khuonAi } from "./print-khuon";
import { aiTemplateBlank, uploadTemplateBlank } from "./print-blanks";
import { makeBaseKhuonPhoi } from "./fulfiller-phoi";
import { createArtwork, createProductFromTemplate } from "./print-products";
import * as artworks from "./artworks";
import * as artworkLink from "./artwork-link";
import * as versionPhoi from "./version-phoi";
import * as photoTasks from "./photo-tasks";
import { listPhotoLog } from "./photo-log";
import * as fonts from "./fonts";
import * as productMockups from "./product-mockups";
import * as mockupSamples from "./mockup-samples";
import { autoDeploy } from "./auto-deploy";
import { cronTemplateCdn } from "./template-cdn";
import { cronGetit } from "./getit-sync";
import * as packs from "./mockup-packs";
import { dispatchChar } from "./char/router";
import * as packImages from "./pack-images";
import * as prices from "./price-tables";
import * as bases from "./base-products";
import * as studios from "./studios";
import * as renderJobs from "./render-jobs";
import { getBaseStoreState, republishBase } from "./base-republish";
import { autoBaseScenes, autoBaseScenesState, cronBaseScenes, makeBaseScene } from "./base-scenes";
import { makeBaseAssembly } from "./base-assembly";
import { fitArtworkToBase } from "./artwork-fit";
import * as baseImport from "./base-import";
import * as stores from "./stores";
import * as carts from "./carts";
import { printsHealth, remakeCartPrint } from "./cart-print";
import { mcpEndpoint } from "./mcp/server";
import { asJob, pollJob } from "./jobs";
import { agentStatus, answerAgentTask, cancelAgentTask, createAgentTask, getAgentTask, listAgentTasks } from "./agent/tasks";
import { injectAgentTask } from "./agent/inbox";

export interface CtRouteContext {
  params: Promise<{ path?: string[] }>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function readJson<T>(req: NextRequest): Promise<T | null> {
  try {
    return (await req.json()) as T;
  } catch {
    return null;
  }
}

/** Public origin, honouring a reverse proxy (the template URL is pasted into Shopify). */
function publicOrigin(req: NextRequest): string {
  const host = req.headers.get("x-forwarded-host");
  const proto = req.headers.get("x-forwarded-proto") ?? "https";
  return host ? `${proto}://${host}` : req.nextUrl.origin;
}

async function dispatchPublic(req: NextRequest, path: string[]): Promise<NextResponse> {
  const [, resource, id] = path;
  if (req.method === "OPTIONS") return h.publicPreflight();
  if (resource === "prints-health" && path.length === 2 && req.method === "GET") return printsHealth();
  if (!id || !UUID.test(id)) return h.jsonError("id không hợp lệ", 400);
  if (resource === "jobs" && req.method === "GET") return pollJob(id, true, h.CORS_HEADERS);
  if (resource === "templates" && req.method === "GET") {
    const v = Number(req.nextUrl.searchParams.get("version"));
    return h.publicTemplate(id, Number.isInteger(v) && v > 0 ? v : null);
  }
  const ip = () => clientIp(req.headers);
  if (resource === "uploads" && req.method === "POST") return h.publicUpload(id, await req.formData(), ip(), req.headers.get("origin"));
  if (resource === "carts" && req.method === "POST") return carts.publicCart(id, await req.text(), ip());
  if (resource === "photo" && req.method === "POST") return h.publicPhoto(id, await req.formData(), ip(), req.headers.get("origin"));
  if (resource === "quota" && req.method === "GET") return photoTasks.aiQuotaStatus(ip());
  // Photo tasks (server/photo-tasks.ts): POST tasks/:productId starts one, GET tasks/:taskId, POST tasks/:taskId/phoi.
  if (resource === "tasks") {
    if (req.method === "GET" && path.length === 3) return photoTasks.photoTaskStatus(id);
    if (req.method === "POST" && path.length === 3) return photoTasks.createPhotoTask(id, await req.formData(), ip(), req.headers.get("origin"));
    if (req.method === "POST" && path[3] === "phoi") return photoTasks.requestTaskPhoi(id, await readJson<unknown>(req), req.headers.get("origin"));
  }
  return h.jsonError("Not found", 404);
}

/**
 * File urls in a JSON answer moved to the side that reads it (r2.ts r2RewriteUrls): the storefront (`public/*`,
 * Shopify customers in the US) gets the R2 custom domain, everyone else (the team in Vietnam) gets /files/ —
 * also for the few urls stored on the custom domain on 2026-11-12. The DB is never touched.
 */
async function withFileUrls(res: NextResponse, to: "storefront" | "editor"): Promise<NextResponse> {
  if (!(res.headers.get("content-type") ?? "").includes("application/json") || !res.body) return res;
  const text = await res.text();
  const out = r2RewriteUrls(text, to);
  const headers = new Headers(res.headers);
  headers.delete("content-length");
  return new NextResponse(out, { status: res.status, statusText: res.statusText, headers });
}

async function dispatch(req: NextRequest, ctx: CtRouteContext): Promise<NextResponse> {
  const path = (await ctx.params).path ?? [];
  return withFileUrls(await dispatchRaw(req, path), path[0] === "public" ? "storefront" : "editor");
}

async function dispatchRaw(req: NextRequest, path: string[]): Promise<NextResponse> {
  // `?async=1` (lib/job-fetch.ts): a POST still running after a few seconds becomes a job to poll (server/jobs.ts).
  // The body is read whole first — the request ends with the 202 while the work goes on.
  if (req.method === "POST" && req.nextUrl.searchParams.get("async") === "1" && path[0] !== "mcp") {
    const copy = new NextRequest(req.url, { method: "POST", headers: req.headers, body: await req.arrayBuffer() });
    const isPublic = path[0] === "public";
    return asJob(() => route(copy, path), isPublic, isPublic ? h.CORS_HEADERS : {});
  }
  return route(req, path);
}

async function route(req: NextRequest, path: string[]): Promise<NextResponse> {
  if (path[0] === "public") return dispatchPublic(req, path);
  if (path[0] === "cron" && path[1] === "cleanup" && req.method === "POST") return h.cronCleanup(req.headers.get("authorization"));
  if (path[0] === "cron" && path[1] === "template-cdn" && req.method === "POST") return cronTemplateCdn(req.headers.get("authorization"));
  if (path[0] === "cron" && path[1] === "getit" && req.method === "POST") return cronGetit(req.headers.get("authorization"));
  if (path[0] === "cron" && path[1] === "base-scenes" && req.method === "POST") return cronBaseScenes(req.headers.get("authorization"), await readJson<unknown>(req));
  if (path[0] === "mcp" && path.length === 1) return mcpEndpoint(req);
  // Internal System's «Giỏ chưa có email» tab (server/carts.ts): its own token, no session.
  if (path[0] === "carts-feed" && path.length === 1 && req.method === "GET") return carts.cartsFeed(req.headers.get("authorization"), cartQuery(req));
  // The render machine (server/render-jobs.ts): its own token, no session.
  if (path[0] === "render-worker" && req.method === "POST") {
    const auth = req.headers.get("authorization");
    if (path[1] === "claim" && path.length === 2) return renderJobs.workerClaim(auth, await readJson<unknown>(req));
    const [, jobsWord, jobId, action] = path;
    if (jobsWord === "jobs" && jobId && UUID.test(jobId) && path.length === 4) {
      if (action === "beat") return renderJobs.workerBeat(auth, jobId, await readJson<unknown>(req));
      if (action === "files") return renderJobs.workerUpload(auth, jobId, await req.formData().catch(() => null));
      if (action === "done") return renderJobs.workerDone(auth, jobId, await readJson<unknown>(req));
      if (action === "fail") return renderJobs.workerFail(auth, jobId, await readJson<unknown>(req));
    }
    return h.jsonError("Không có đường này", 404);
  }

  const session = await ctSession();
  if (!session) return h.jsonError("Chưa đăng nhập", 401);

  const [head, id, sub] = path;
  const method = req.method;
  if (head === "jobs" && id && UUID.test(id) && !sub && method === "GET") return pollJob(id, false);
  if (head === "ai") {
    if (id === "providers" && method === "GET") return h.aiProviders();
    if (id === "photo" && method === "GET") return h.photoCapabilitiesResponse();
    if (id === "agent-status" && method === "GET") return agentStatus();
    if (id === "agent-tasks" && !sub && method === "GET") return listAgentTasks(session, req.nextUrl.searchParams.get("kind"), req.nextUrl.searchParams.get("collection"));
    if (id === "agent-tasks" && !sub && method === "POST") return createAgentTask(session, await readJson<unknown>(req));
    if (id === "agent-tasks" && sub && !path[3] && method === "GET") return getAgentTask(session, sub);
    if (id === "agent-tasks" && sub && path[3] === "cancel" && method === "POST") return cancelAgentTask(session, sub);
    if (id === "agent-tasks" && sub && path[3] === "answer" && method === "POST") return answerAgentTask(session, sub, await readJson<unknown>(req));
    if (id === "agent-tasks" && sub && path[3] === "inject" && method === "POST") return injectAgentTask(session, sub, await readJson<unknown>(req));
    return h.jsonError("Not found", 404);
  }
  if (head === "library") return dispatchLibrary(req, session, path);
  // The team's font library (server/fonts.ts) and every product's artworks (server/artworks.ts).
  if (head === "fonts" && !id && method === "GET") return fonts.listFonts(session);
  if (head === "fonts" && !id && method === "POST") return fonts.uploadFont(session, await req.formData().catch(() => null));
  if (head === "fonts" && id && UUID.test(id) && !sub && method === "DELETE") return fonts.deleteFont(session, id);
  if (head === "artworks" && !id && method === "GET") {
    const product = req.nextUrl.searchParams.get("product");
    return artworks.listAllArtworks(session, product && UUID.test(product) ? product : null);
  }
  if (head === "char") return dispatchChar(req, session, path);
  if (head === "stores" && !id && method === "GET") return stores.listStores(session);
  if (head === "carts" && !id && method === "GET") return carts.listCarts(session, cartQuery(req));
  if (head === "photo-log" && !id && method === "GET")
    return listPhotoLog(session, { ...cartQuery(req), site: req.nextUrl.searchParams.get("site"), status: req.nextUrl.searchParams.get("status") });
  if (head === "carts" && id && UUID.test(id) && sub === "print" && method === "POST") return remakeCartPrint(session, id);
  if (head === "stores" && id === "current" && !sub && method === "PUT") return stores.setCurrentStore(session, await readJson<unknown>(req));
  // Import product base from a fulfiller (server/base-import.ts): Printbelle's API, Merchize through Teeinblue.
  if (head === "base-import" && id === "catalog" && !sub && method === "GET") {
    const sp = req.nextUrl.searchParams;
    return baseImport.importCatalog(session, sp.get("provider"), sp.get("q")?.trim() ?? "", sp.get("page"), sp.get("filter"));
  }
  if (head === "base-import" && id === "import" && !sub && method === "POST") return baseImport.importBase(session, await readJson<unknown>(req));
  if (head === "base-import" && id === "teeinblue" && !sub && method === "GET") return baseImport.getTeeinblueStatus();
  if (head === "base-import" && id === "teeinblue" && !sub && method === "POST") return baseImport.setTeeinblue(session, await readJson<unknown>(req));
  if (head === "base-import" && id === "refresh" && !sub && method === "POST") return baseImport.refreshFulfillerBase(session, await readJson<unknown>(req));
  const storeParam = req.nextUrl.searchParams.get("store");
  if (head === "shopify" && id === "products" && !sub && method === "GET") return h.shopifySearch(session, storeParam, req.nextUrl.searchParams.get("q")?.trim() ?? "");
  if (head === "shopify" && id === "collections" && !sub && method === "GET") return h.shopifyCollections(session, storeParam);
  if (head === "shopify" && id === "collections" && !sub && method === "POST") return h.shopifyCreateCollection(session, storeParam, await readJson<unknown>(req));
  // Khuôn in (server/print-templates.ts) and products made on one (server/print-products.ts).
  if (head === "print-templates" && id === "images" && !sub && method === "POST") return printTpl.uploadTemplateImage(session, await req.formData());
  if (head === "print-templates" && id === "ai" && !sub && method === "POST") return khuonAi(session, await readJson<unknown>(req));
  if (head === "print-templates" && id && UUID.test(id) && sub === "blanks" && method === "POST") {
    return path[3] === "ai" ? aiTemplateBlank(session, id, await readJson<unknown>(req)) : uploadTemplateBlank(session, id, await req.formData());
  }
  if (head === "products" && id === "from-template" && !sub && method === "POST") return createProductFromTemplate(session, (await readJson<Record<string, unknown>>(req)) ?? {});
  if (head === "products" && id === "artwork" && !sub && method === "POST") return createArtwork(session, await readJson<unknown>(req));
  // Not an id: must come before the UUID check below (it answered "id không hợp lệ" to every upload, 2026-11-06).
  if (head === "ai-styles" && id === "refs" && !sub && method === "POST") {
    const form = await req.formData().catch(() => null);
    return st.uploadAiStyleRefs(session, form);
  }
  if (head === "studios" && id === "find" && !sub && method === "GET") return studios.findStudio(session, req.nextUrl.searchParams.get("q") ?? "");
  // Versions, uploaded .blend, the studio agent (server/studio-versions.ts, migration 051).
  if (head === "studios" && id === "upload" && !sub && method === "POST") {
    const form = await req.formData().catch(() => null);
    const f = form?.get("file");
    const g = (k: string) => (typeof form?.get(k) === "string" ? String(form?.get(k)) : undefined);
    return versions.uploadBlend(session, { file: f instanceof Blob ? f : null, url: g("url"), studio_id: g("studio_id") || undefined, name: g("name"), print_object: g("print_object"), print_material: g("print_material"), note: g("note") });
  }
  if (head === "studios" && id === "design" && !sub && method === "POST") return versions.designStudio(session, await readJson<unknown>(req));
  if (head === "studios" && id === "videos" && sub === "montage" && !path[3] && method === "POST") return (await import("./studio-videos")).makeStudioVideo(session, await readJson<unknown>(req));
  if (head === "studios" && id === "quick-mockups" && !sub && method === "POST") return (await import("./studio-quick")).quickMockups(session, await readJson<unknown>(req));
  if (id && !UUID.test(id)) return h.jsonError("id không hợp lệ", 400);
  if (head === "print-templates" && !sub) {
    if (!id && method === "GET") return printTpl.listTemplates(session);
    if (!id && method === "POST") return printTpl.createTemplate(session, (await readJson<Record<string, unknown>>(req)) ?? {});
    if (id && method === "PATCH") return printTpl.updateTemplate(session, id, (await readJson<Record<string, unknown>>(req)) ?? {});
    if (id && method === "DELETE") return printTpl.deleteTemplate(session, id);
  }

  if (head === "presets" && !id && method === "GET") return lib.listPresets(session, req.nextUrl.searchParams.get("kind"));

  // Studio 3D (server/studios.ts).
  if (head === "studios" && !id && method === "GET" && req.nextUrl.searchParams.get("full") === "1") return studios.listStudioSummaries(session);
  if (head === "studios" && !id && method === "GET") return studios.listStudios(session, req.nextUrl.searchParams.get("base"));
  if (head === "studios" && !id && method === "POST") return studios.createStudio(session, await readJson<unknown>(req));
  if (head === "studios" && id && UUID.test(id)) {
    if (!sub && method === "GET") return studios.getStudio(session, id);
    if (!sub && method === "PATCH") return studios.updateStudio(session, id, await readJson<unknown>(req));
    if (!sub && method === "DELETE") return studios.deleteStudio(session, id);
    if (sub === "duplicate" && !path[3] && method === "POST") return studios.duplicateStudio(session, id, await readJson<unknown>(req));
    if (sub === "edits" && !path[3] && method === "PUT") return studios.setStudioEdits(session, id, await readJson<unknown>(req));
    if (sub === "shots" && !path[3] && method === "POST") return studios.createShot(session, id, await readJson<unknown>(req));
    if (sub === "shots" && path[3] && UUID.test(path[3]) && !path[4] && method === "PATCH") return studios.updateShot(session, id, path[3], await readJson<unknown>(req));
    if (sub === "shots" && path[3] && UUID.test(path[3]) && !path[4] && method === "DELETE") return studios.deleteShot(session, id, path[3]);
    if (sub === "build" && !path[3] && method === "POST") return renderJobs.buildStudioScene(session, id);
    if (sub === "versions" && !path[3] && method === "GET") return versions.listVersions(session, id);
    if (sub === "versions" && /^\d+$/.test(path[3] ?? "") && path[4] === "restore" && method === "POST") return versions.restoreVersion(session, id, Number(path[3]));
    if (sub === "redesign" && !path[3] && method === "POST") return versions.redesignStudio(session, id, await readJson<unknown>(req));
    if (sub === "shots" && path[3] && UUID.test(path[3]) && path[4] === "render" && !path[5] && method === "POST") return renderJobs.renderShot(session, id, path[3]);
    if (sub === "moves" && path[3] === "plan" && !path[4] && method === "POST") return (await import("./studio-videos")).planCameraMove(session, id, await readJson<unknown>(req));
    if (sub === "moves" && path[3] === "render" && !path[4] && method === "POST") return (await import("./studio-videos")).renderCameraMove(session, id, await readJson<unknown>(req));
    if (sub === "shots" && path[3] && UUID.test(path[3]) && path[4] === "duplicate" && !path[5] && method === "POST") return studios.duplicateShot(session, id, path[3], await readJson<unknown>(req));
    if (sub === "shots" && path[3] && UUID.test(path[3]) && path[4] === "mockup" && !path[5] && method === "POST") return (await import("./studio-mockups")).studioMockup(session, id, path[3], await readJson<unknown>(req));
  }
  if (head === "studio-shots" && !id && method === "GET") return studios.listReadyShots(session);
  if (head === "products" && id && UUID.test(id) && sub === "shots" && !path[3] && method === "GET") return studios.productShots(session, id);
  if (head === "products" && id && UUID.test(id) && sub === "shots" && !path[3] && method === "PUT") return studios.setProductShots(session, id, await readJson<unknown>(req));
  if (head === "render-jobs" && !id && method === "GET") {
    const sp = req.nextUrl.searchParams;
    const pr = sp.get("product");
    return renderJobs.listRenderJobs(session, sp.get("shot"), sp.get("status"), pr && UUID.test(pr) ? pr : null);
  }
  if (head === "render-jobs" && id && UUID.test(id) && !sub && method === "GET") return renderJobs.getRenderJob(session, id);
  if (head === "render-jobs" && id && UUID.test(id) && !path[3] && method === "POST" && (sub === "relight" || sub === "repaste" || sub === "adopt" || sub === "dismiss")) {
    const m = await import("./studio-mockups");
    if (sub === "relight") return m.relightAgain(session, id, await readJson<unknown>(req));
    if (sub === "repaste") return m.repasteRelight(session, id, await readJson<unknown>(req));
    if (sub === "adopt") return m.adoptTrial(session, id, await readJson<unknown>(req));
    return m.dismissTrial(session, id);
  }
  if (head === "render-jobs" && id && UUID.test(id) && sub === "cancel" && !path[3] && method === "POST") return renderJobs.cancelRenderJob(session, id);
  if (head === "base-products" && id && UUID.test(id) && sub === "studios" && !path[3] && method === "PUT") return studios.setBaseStudios(session, id, await readJson<unknown>(req));

  if (head === "base-products" && !sub) {
    if (!id && method === "GET") return bases.listBaseProducts(session);
    if (!id && method === "POST") return bases.createBaseProduct(session, await readJson<unknown>(req));
    if (id && method === "GET") return bases.getBaseProduct(session, id);
    if (id && method === "PATCH") return bases.updateBaseProduct(session, id, await readJson<unknown>(req));
    if (id && method === "DELETE") return bases.deleteBaseProduct(session, id);
  }
  if (head === "base-products" && id && sub === "clone" && !path[3] && method === "POST") return bases.cloneBaseProduct(session, id, await readJson<unknown>(req));
  if (head === "base-products" && id && sub === "republish" && !path[3] && method === "GET") return getBaseStoreState(session, id);
  if (head === "base-products" && id && sub === "republish" && !path[3] && method === "POST") return republishBase(session, id, publicOrigin(req));
  if (head === "base-products" && id && sub === "scenes" && !path[3] && method === "POST") return makeBaseScene(session, id, await readJson<unknown>(req));
  if (head === "base-products" && id && sub === "khuon-phoi" && !path[3] && method === "POST") return makeBaseKhuonPhoi(session, id);
  if (head === "base-products" && id && sub === "assembly" && !path[3] && method === "POST") return makeBaseAssembly(session, id, await readJson<unknown>(req));
  if (head === "base-products" && id && sub === "scenes" && path[3] === "auto" && method === "POST") return autoBaseScenes(session, id);
  if (head === "base-products" && id && sub === "scenes" && path[3] === "auto" && method === "GET") return autoBaseScenesState(id);
  if (head === "price-tables" && !sub) {
    if (!id && method === "GET") return prices.listPriceTables(session);
    if (!id && method === "POST") return prices.createPriceTable(session, await readJson<unknown>(req));
    if (id && method === "PATCH") return prices.updatePriceTable(session, id, await readJson<unknown>(req));
    if (id && method === "DELETE") return prices.deletePriceTable(session, id);
  }
  if (head === "ai-styles" && id && sub === "demo" && method === "POST") {
    const form = await req.formData().catch(() => null);
    return st.makeAiStyleDemo(session, id, form);
  }
  if (head === "ai-styles" && !sub) {
    if (!id && method === "GET") return st.listAiStyles(session);
    const body = method === "POST" || method === "PATCH" ? await readJson<CtAiStyleBody>(req) : null;
    if (!id && method === "POST") return body ? st.createAiStyle(session, body) : h.jsonError("Body không hợp lệ", 400);
    if (id && method === "PATCH") return body ? st.updateAiStyle(session, id, body) : h.jsonError("Body không hợp lệ", 400);
    if (id && method === "DELETE") return st.deleteAiStyle(session, id);
  }

  // The list's "Người đăng" filter, kept in the DB (migration 038).
  if (head === "list-owners" && !id && method === "PUT") return h.saveListOwners(session, await readJson<unknown>(req));

  if (head === "products") {
    if (!id) {
      if (method === "GET") {
        const kind = req.nextUrl.searchParams.get("kind");
        const sp = req.nextUrl.searchParams;
        return h.listProducts(session, sp.get("q")?.trim() ?? "", kind === "artwork" || kind === "product" ? kind : null, sp.get("store"), {
          offset: Number(sp.get("offset") ?? 0),
          limit: sp.get("limit") ? Number(sp.get("limit")) : undefined,
          owners: ownersParam(sp.get("owners")),
          hearted: sp.get("hearted") === "mine" ? "mine" : sp.get("hearted") === "1" ? "all" : undefined,
          ads: sp.get("ads") === "1",
        });
      }
      if (method === "POST") {
        const body = await readJson<CtCreateProductBody>(req);
        return body ? h.createProduct(session, body) : h.jsonError("Body không hợp lệ", 400);
      }
    } else if (!sub) {
      if (method === "GET") return h.getBundle(session, id);
      if (method === "PATCH") {
        const body = await readJson<CtUpdateProductBody>(req);
        return body ? h.updateProduct(session, id, body) : h.jsonError("Body không hợp lệ", 400);
      }
      if (method === "DELETE") return h.deleteProduct(session, id);
    } else if (sub === "heart" && !path[3] && method === "PUT") {
      const body = await readJson<{ on?: unknown }>(req);
      return h.setProductHeart(session, id, body?.on !== false);
    } else if (sub === "neighbors" && !path[3] && method === "GET") {
      return h.productNeighbors(session, id);
    } else if (sub === "design" && method === "PUT") {
      const body = await readJson<CtSaveDesignBody>(req);
      return body ? h.saveDesign(session, id, body) : h.jsonError("Body không hợp lệ", 400);
    } else if (sub === "publish" && method === "POST") {
      return h.publish(session, id, publicOrigin(req));
    } else if (sub === "deploy" && path[3] === "auto" && method === "POST") {
      return autoDeploy(session, id, publicOrigin(req));
    } else if (sub === "deploy" && method === "POST") {
      return h.deploy(session, id, await readJson<unknown>(req), publicOrigin(req));
    } else if (sub === "shopify" && path[3] === "open" && method === "GET") {
      return h.shopifyOpen(session, id);
    } else if (sub === "shopify" && method === "GET") {
      return h.shopifyStatus(session, id);
    } else if (sub === "assets" && method === "POST") {
      return h.uploadAsset(session, id, await req.formData());
    } else if (sub === "photo" && method === "POST") {
      return h.editorPhoto(session, id, await req.formData());
    } else if (sub === "print-pack" && method === "POST") {
      return h.editorPrintPack(session, id, await req.formData());
    } else if (sub === "artwork" && !path[3] && method === "GET") {
      return artworkLink.artworkStatus(session, id);
    } else if (sub === "artwork-products" && !path[3] && method === "POST") {
      return artworkLink.createFromArtwork(session, id, await readJson<unknown>(req));
    } else if (sub === "artwork-products" && path[3] === "sync" && method === "POST") {
      return artworkLink.syncManyFromArtwork(session, id, await readJson<unknown>(req));
    } else if (sub === "artwork-sync" && !path[3] && method === "POST") {
      return artworkLink.syncFromArtwork(session, id);
    } else if (sub === "version-phoi" && !path[3] && method === "POST") {
      return versionPhoi.makeVersionPhoi(session, id, await req.formData());
    } else if (sub === "version-phoi" && !path[3] && method === "GET") {
      return versionPhoi.versionPhoiStatus(session, id);
    } else if (sub === "version-phoi" && !path[3] && method === "DELETE") {
      const q = new URL(req.url).searchParams;
      return versionPhoi.deleteVersionPhoi(session, id, q.get("mainId") ?? "", q.get("baseId") ?? "");
    } else if (sub === "placement" && !path[3] && method === "POST") {
      return artworkLink.setPlacement(session, id, await readJson<unknown>(req));
    } else if (sub === "clone" && !path[3] && method === "POST") {
      return artworkLink.cloneProduct(session, id, await readJson<unknown>(req));
    } else if (sub === "photo-fade" && !path[3] && method === "POST") {
      return h.setPhotoFade(session, id, await readJson<unknown>(req), publicOrigin(req));
    } else if (sub === "photo-multi" && !path[3] && method === "POST") {
      return h.setPhotoMulti(session, id, await readJson<unknown>(req), publicOrigin(req));
    } else if (sub === "multi-photo" && !path[3] && method === "POST") {
      return h.setMultiPhoto(session, id, await readJson<unknown>(req), publicOrigin(req));
    } else if (sub === "preview-box" && !path[3] && method === "POST") {
      return artworkLink.setPreviewBox(session, id, await readJson<unknown>(req));
    } else if (sub === "fit-base" && !path[3] && method === "POST") {
      return fitArtworkToBase(session, id);
    } else if (sub === "artworks" && !path[3] && method === "GET") {
      return artworks.listProductArtworks(session, id);
    } else if (sub === "artworks" && !path[3] && method === "POST") {
      return artworks.saveProductArtwork(session, id, await req.formData());
    } else if (sub === "artworks" && path[3] === "prune" && method === "POST") {
      return artworks.pruneProductArtworks(session, id, await readJson<unknown>(req));
    } else if (sub === "mockups" && method === "GET") {
      return productMockups.listMockupJobs(session, id);
    } else if (sub === "mockups" && path[3] === "failed" && method === "DELETE") {
      return productMockups.clearFailedMockupJobs(session, id);
    } else if (sub === "mockups" && path[3] === "auto" && method === "POST") {
      return productMockups.autoProductMockups(session, id);
    } else if (sub === "mockups" && path[3] === "blocks" && method === "POST") {
      return productMockups.setOwnMockupBlocks(session, id, await readJson<unknown>(req));
    } else if (sub === "mockups" && path[3] === "base-refs" && method === "POST") {
      return productMockups.setOwnBaseRefs(session, id, await readJson<unknown>(req));
    } else if (sub === "mockups" && path[3] === "prompt" && method === "POST") {
      return productMockups.clearOwnMockupScenes(session, id);
    } else if (sub === "mockups" && path[3] === "samples" && method === "POST") {
      return mockupSamples.mockupSamples(session, id, await readJson<unknown>(req));
    } else if (sub === "mockups" && method === "POST") {
      return productMockups.makeProductMockups(session, id, await req.formData());
    } else if (sub === "blank" && method === "POST") {
      return productMockups.makeProductBlank(session, id);
    } else if (sub === "mains") {
      const assetId = path[3];
      if (!assetId && method === "POST") {
        const body = await readJson<{ asset_id: string }>(req);
        return body && UUID.test(body.asset_id ?? "") ? lib.linkProductMain(session, id, body.asset_id) : h.jsonError("Body không hợp lệ", 400);
      }
      if (assetId && UUID.test(assetId) && method === "DELETE") return lib.unlinkProductMain(session, id, assetId);
    }
  }

  if (head === "assets" && id && !sub) {
    if (method === "PATCH") {
      const body = await readJson<CtUpdateAssetBody>(req);
      return body ? h.updateAsset(session, id, body) : h.jsonError("Body không hợp lệ", 400);
    }
    if (method === "DELETE") return h.deleteAsset(session, id);
  }
  if (head === "assets" && id && sub === "promote" && method === "POST") {
    const body = await readJson<{ category_id: string | null }>(req);
    const cat = body?.category_id ?? null;
    return cat === null || UUID.test(cat) ? lib.promoteAsset(session, id, cat) : h.jsonError("category_id không hợp lệ", 400);
  }
  if (head === "assets" && id && sub === "file" && method === "PUT") {
    return h.replaceAssetFile(session, id, await req.formData());
  }

  return h.jsonError("Not found", 404);
}

async function dispatchLibrary(req: NextRequest, session: CtSession, path: string[]): Promise<NextResponse> {
  const [, resource, id, sub] = path;
  const method = req.method;
  if (resource === "packs" && id === "images" && !sub && method === "POST") return packs.uploadPackImage(session, await req.formData());
  if (resource === "pack-images") {
    if (!id && method === "GET") return packImages.listPackImages(session, req.nextUrl.searchParams);
    if (!id && method === "POST") return packImages.uploadPackLibraryImage(session, await req.formData());
    if (id && UUID.test(id) && !sub && method === "GET") return packImages.getPackImage(session, id);
    if (id && UUID.test(id) && !sub && method === "DELETE") return packImages.deletePackImage(session, id);
    return h.jsonError("Not found", 404);
  }
  if (id && !UUID.test(id)) return h.jsonError("id không hợp lệ", 400);
  if (resource === "packs" && !sub) {
    if (!id && method === "GET") return packs.listPacks(session);
    const body = method === "POST" || method === "PATCH" ? await readJson<CtMockupPackBody>(req) : null;
    if (!id && method === "POST") return body ? packs.createPack(session, body) : h.jsonError("Body không hợp lệ", 400);
    if (id && method === "PATCH") return body ? packs.updatePack(session, id, body) : h.jsonError("Body không hợp lệ", 400);
    if (id && method === "DELETE") return packs.deletePack(session, id);
  }
  if (resource === "categories" && !sub) {
    if (!id && method === "GET") return lib.listCategories(session);
    const body = method === "POST" || method === "PATCH" ? await readJson<CtCategoryBody>(req) : null;
    if (!id && method === "POST") return body ? lib.createCategory(session, body) : h.jsonError("Body không hợp lệ", 400);
    if (id && method === "PATCH") return body ? lib.updateCategory(session, id, body) : h.jsonError("Body không hợp lệ", 400);
    if (id && method === "DELETE") return lib.deleteCategory(session, id);
  }
  if (resource === "cliparts") {
    if (!id && method === "GET") {
      const params = req.nextUrl.searchParams;
      const category = params.get("category");
      if (category && category !== "none" && !UUID.test(category)) return h.jsonError("category không hợp lệ", 400);
      return lib.listCliparts(session, category, params.get("q")?.trim() ?? "");
    }
    if (!id && method === "POST") return lib.uploadClipart(session, await req.formData());
    if (id && sub === "usage" && method === "GET") return lib.getClipartUsage(session, id);
    if (id && sub === "materials" && method === "GET") return lib.getClipartMaterials(session, id);
    if (id && !sub && method === "PATCH") {
      const body = await readJson<CtUpdateClipartBody>(req);
      return body ? lib.updateClipart(session, id, body) : h.jsonError("Body không hợp lệ", 400);
    }
    if (id && !sub && method === "DELETE") return lib.deleteClipart(session, id, req.nextUrl.searchParams.get("force") === "1");
    if (id && sub === "replace" && method === "POST") {
      const body = await readJson<{ with?: string; keep_renditions?: boolean }>(req);
      return body?.with && UUID.test(body.with) ? lib.replaceClipart(session, id, body.with, body.keep_renditions === true) : h.jsonError("Thiếu id bản mới", 400);
    }
  }
  return h.jsonError("Not found", 404);
}

export const ctRouteHandlers = {
  GET: dispatch,
  POST: dispatch,
  PUT: dispatch,
  PATCH: dispatch,
  DELETE: dispatch,
  OPTIONS: dispatch,
};

function cartQuery(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const n = Number(sp.get("limit"));
  return { from: sp.get("from") ?? sp.get("since"), to: sp.get("to") ?? sp.get("until"), store: sp.get("store"), limit: Number.isInteger(n) && n > 0 ? n : undefined };
}

/** ?owners=saved → the user's ticked people from the DB; ?owners=a,b → those; absent → no filter, no people list. */
function ownersParam(raw: string | null): "saved" | string[] | undefined {
  if (!raw) return undefined;
  if (raw === "saved") return "saved";
  return raw.split(",").map((x) => x.trim()).filter(Boolean);
}
