/**
 * MCP tools for khuôn in + artwork (types/print.ts): an agent (or a user's Claude) lays out a product from library
 * cliparts on a template, looks at it, fixes it — no picture is drawn by AI here.
 *
 *   list_print_templates / get_print_template   the pieces: sheet px, cut line, safe zone, holes, zones, sizes
 *   create_artwork_product                       a product on a template with its layers (cliparts, texts, photo
 *                                                zones, fills) → product id + where each main element sits
 *   set_artwork_layers                           replace a product's layers (the khuôn layer stays)
 *   render_artwork                               a picture of it with the khuôn drawn over, or its print file
 *                                                (server/print-render.ts) — default options or the ones named
 *   check_artwork                                every main element inside the safe zone?
 *   list_product_options                         the layers the customer picks in, with their options / text lists
 *   make_product_mockups / wait_product_mockups  the print (chosen options) on the phôi + AI lifestyle photos, the
 *                                                same pipeline as the editor's Mockups tab (server/product-mockups.ts)
 *
 * Coordinates are the template's sheet px (x, y = top-left). A layer with several asset_ids offers them as the
 * customer's options (first = default). A flat design generated with the template drawn in it and cut into cliparts
 * keeps each clipart's box: pass those boxes and the product matches the generated picture.
 */

import sharp from "sharp";
import { CT_CONFIG, CT_FONTS, CT_TABLES } from "../../config";
import type { CtAiStyleParams, CtAsset, CtBounds, CtProduct, CtRegion, CtRegionItem, CtSelection, CtShape } from "../../types";
import type { CtPrintBlank, CtPrintSpec, CtPrintTemplate } from "../../types/print";
import { defaultRegionConfig, normalizeProductConfig } from "../../lib/design";
import { newId, shapeBounds } from "../../lib/geometry";
import { normalizePrintSpec, safeShapes, sizedTemplateSpec } from "../../lib/print-template";
import { str } from "../ai/llm";
import { aiStyleRef, isAiStyleRef, withAiStyles } from "../../lib/photo-styles";
import { CT_AI_STYLE_ASPECTS, CT_AI_STYLE_NAME_MAX, CT_AI_STYLE_PROMPT_MAX, aiStyleAsksName, isAiStyleAspect, normalizeAiStyleParams } from "../../lib/ai-style-models";
import { photoNameConfig } from "../../lib/photo-name";
import { ctLibraryPath, ctUpload } from "../storage";
import { siteUrl } from "../site-url";
import { frameRegion, makeBaseArtwork, makeTemplateProduct, productPrintOf, type PrintDb } from "../print-products";
import { loadBaseProduct } from "../base-products";
import { loadArtwork, renderArtwork, safeReport, type ArtworkBundle } from "../print-render";
import { productOptions, selectionFromNames } from "../product-options";
import { canVaryMockups, failOrphans, makeProductBlank, mockupPrintSide, productBlocks, productMockups, saveOwnMockupPrompt, variedProductMockups } from "../product-mockups";
import { CT_MOCKUP_BLOCK_REFS_MAX, badBlockRefs, mockupBlockList } from "../../lib/mockup-prompt";
import { serviceSession } from "../char/product";
import type { CtPackImage } from "../../types";
import { CT_PHOTO_MULTI_MAX } from "../../types";
import { normalizeCustomerPhoto } from "../../lib/deploy-draft";

/** create_artwork_product / set_artwork_layers customer_photo (2026-12-02): the photo button rule kept on the artwork, copied to its products. */
const ARTWORK_PHOTO_PROP = {
  type: "object",
  description:
    'The customer photo BUTTON for this artwork\'s products (a plain upload on the Shopify page — the photos kept as they are, links in the order, no AI; not a photo layer): {"enabled": true, "label": "Your pets\' photos", "max_photos": 1..10, "exact_count": true = Add to cart only with EXACTLY max_photos photos, "required": true}. Kept on the artwork and copied to every product made from it afterwards (make_product_from_artwork); a product already made → save_deploy_draft customer_photo. {"enabled": false} = no button.',
} as const;

async function saveArtworkPhoto(db: PrintDb, id: string, raw: unknown): Promise<unknown> {
  if (!raw || typeof raw !== "object") return undefined;
  const p = raw as Record<string, unknown>;
  const { data } = await db.from(CT_TABLES.products).select("config").eq("id", id).maybeSingle<{ config: Record<string, unknown> | null }>();
  const cfg = normalizeProductConfig(data?.config);
  const customerPhoto = normalizeCustomerPhoto({ ...cfg.customerPhoto, ...p, ...(p.max_photos !== undefined ? { maxPhotos: p.max_photos } : {}), ...(p.exact_count !== undefined ? { exact: p.exact_count === true } : {}) });
  const { error } = await db.from(CT_TABLES.products).update({ config: { ...(data?.config ?? {}), customerPhoto } }).eq("id", id);
  if (error) throw new Error(error.message);
  return customerPhoto;
}
import type { CtSession } from "../supabase";
import { templateRow } from "../print-templates";
import * as h from "../handlers";
import { makeVersionThumbs } from "../version-thumbs";
import { addTemplateBlank, saveTemplateBlanks, setDefaultBlank } from "../print-blanks";
import { fetchImage } from "../char/files";
import { insertClipart, isOwnUploadUrl } from "../library";
import { json } from "./task-common";
import type { CtMcpContext, CtMcpTool } from "./tools";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One layer as the agent describes it. */
interface LayerArg {
  type?: unknown;
  name?: unknown;
  label?: unknown;
  asset_ids?: unknown;
  x?: unknown;
  y?: unknown;
  w?: unknown;
  h?: unknown;
  rotation?: unknown;
  text?: unknown;
  editable?: unknown;
  max_chars?: unknown;
  font?: unknown;
  font_size?: unknown;
  color?: unknown;
  shape?: unknown;
  styles?: unknown;
  default_style?: unknown;
  input?: unknown;
  placeholder?: unknown;
  name_label?: unknown;
  multi?: unknown;
  max_photos?: unknown;
  exact_count?: unknown;
  fade?: unknown;
  zone?: unknown;
  mode?: unknown;
  tile?: unknown;
  print_only?: unknown;
}

const num = (v: unknown, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? v : fallback);

const LAYERS_DOC =
  'Layers, bottom first. Each: {"type": "clipart" | "text" | "photo" | "fill", "name": "…", "label": customer-facing question ("Choose your dog")}. ' +
  'clipart: "asset_ids" (library clipart ids — several = the customer picks one, first is the default) or "image_url" / "image_urls" (https pictures — a finished design: put in the library for you; a file on this machine → flexiprint_upload_image first), "x","y","w","h" (the box the picture is fitted into, sheet px), optional "rotation" (deg). ' +
  'text: "text", box x/y/w/h, "editable" (true = the customer types it, e.g. a name; false = fixed), "max_chars", "font" (Google font family), "font_size" px, "color" "#rrggbb". ' +
  'photo: a customer photo zone, box x/y/w/h, "shape" "rect"|"ellipse", optional "styles" (AI style refs "ai:<id>" from list_ai_styles — the customer\'s photo is redrawn in the one they pick, by its demo picture) + "default_style"; "input": "name" = the customer only types a name (no upload) and the zone\'s AI style draws it — a prompt with [NAME], its reference pictures are image 1, 2… (e.g. a name lettered like the artwork); its typed-name field: "label" is shown above it, "placeholder" (hint inside, default "Enter a name"), "max_chars" (1–' + CT_AI_STYLE_NAME_MAX + ', default 12 — e.g. 30 for a whole line like "The Montgomery Family"); on an upload zone whose style asks a name, "name_label" / "placeholder" / "max_chars" set that field; "multi": true (AI upload zone) = the customer adds 1.."max_photos" (≤ ' + CT_PHOTO_MULTI_MAX + ', default ' + CT_PHOTO_MULTI_MAX + ') photos in this ONE zone and its AI style gets them all (images 1..N, its refs after), "exact_count": true = the customer must add EXACTLY max_photos (fewer → English warning, no Add to cart; without it 1..max_photos and the prompt must cope) — or set_photo_multi later; "fade": false = no soft fade where the frame crops the picture (one that fills the zone, a grid) — or set_photo_fade. ' +
  'fill: covers a zone with a picture — "zone" (a template zone id, or "sheet" = the whole cut piece), "asset_ids" (options), "mode" "cover" (one picture, e.g. a background) | "tile" (a repeated pattern, "tile" px wide), "print_only" (true: printed but not drawn on the product photo — a background whose options each have their own mockup photo).';

async function ownerOf(ctx: CtMcpContext, args: Record<string, unknown>, fallback: string | null): Promise<string> {
  if (ctx.caller === "user") {
    const { data } = await ctx.db.auth.getUser();
    if (data.user) return data.user.id;
  }
  const taskId = str(args.task_id);
  if (taskId && UUID.test(taskId)) {
    const { data } = await ctx.db.from(CT_TABLES.agentTasks).select("user_id").eq("id", taskId).maybeSingle<{ user_id: string | null }>();
    if (data?.user_id) return data.user_id;
  }
  if (fallback) return fallback;
  throw new Error("Who owns the product? Pass task_id (the product goes to that task's user).");
}

async function templateOf(db: PrintDb, id: unknown): Promise<CtPrintTemplate> {
  const key = str(id);
  if (!UUID.test(key)) throw new Error("template_id is not a valid id — list_print_templates");
  const { data } = await db.from(CT_TABLES.printTemplates).select("*").eq("id", key).maybeSingle<CtPrintTemplate>();
  if (!data) throw new Error("No such template");
  return templateRow(data);
}

function templateSummary(t: CtPrintTemplate) {
  const b = (s: CtShape) => {
    const x = shapeBounds(s);
    return { type: s.type, x: Math.round(x.x), y: Math.round(x.y), w: Math.round(x.w), h: Math.round(x.h) };
  };
  return {
    id: t.id,
    name: t.name,
    kind: t.kind,
    sheet: { width: t.spec.width, height: t.spec.height, dpi: t.spec.dpi, mm: [t.spec.widthMm, t.spec.heightMm] },
    cutLine: t.spec.outline ? b(t.spec.outline) : null,
    bleedPx: t.spec.bleed,
    safeZone: safeShapes(t.spec).map(b),
    cutOut: t.spec.cuts.map(b),
    zones: t.spec.zones.map((z) => ({ id: z.id, name: z.name, ...b(z.shape) })),
    sizes: t.spec.sizes.map((s) => ({ name: s.name, width: s.width, height: s.height })),
    guideSheet: t.spec.frameUrl,
    notes: t.spec.notes,
    // First = the phôi every product on the khuôn gets (Xem trước, mockups); box = where the sheet sits on its photo.
    blanks: t.spec.blanks.map((x, i) => ({ id: x.id, name: x.name, url: x.url, width: x.width, height: x.height, box: x.box, ai: x.ai, ...(i === 0 ? { default: true } : {}) })),
  };
}

/** A box the agent gave ({x, y, w, h} in photo px), checked against the photo. */
function boxArg(raw: unknown, blank: Pick<CtPrintBlank, "width" | "height">): CtBounds | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const [x, y, w, h] = [r.x, r.y, r.w, r.h].map(Number);
  if (![x, y, w, h].every(Number.isFinite) || w < 8 || h < 8) throw new Error("box: {x, y, w, h} in the phôi photo's px (w, h ≥ 8)");
  if (x < -w || y < -h || x > blank.width || y > blank.height) throw new Error(`box is off the photo (${blank.width} × ${blank.height} px)`);
  return { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
}

/** The phôi photo with the khuôn's cut line (red) and hole drawn where its box puts the sheet — to check the box. */
async function blankPreview(t: CtPrintTemplate, b: CtPrintBlank): Promise<Buffer> {
  const k = b.box.w / Math.max(1, t.spec.width);
  const ky = b.box.h / Math.max(1, t.spec.height);
  const svgShape = (sh: CtShape, stroke: string) => {
    const X = (v: number) => (b.box.x + v * k).toFixed(1);
    const Y = (v: number) => (b.box.y + v * ky).toFixed(1);
    if (sh.type === "rect") return `<rect x="${X(sh.x)}" y="${Y(sh.y)}" width="${(sh.w * k).toFixed(1)}" height="${(sh.h * ky).toFixed(1)}" rx="${((sh.radius ?? 0) * k).toFixed(1)}" fill="none" stroke="${stroke}" stroke-width="3"/>`;
    if (sh.type === "ellipse") return `<ellipse cx="${X(sh.cx)}" cy="${Y(sh.cy)}" rx="${(sh.rx * k).toFixed(1)}" ry="${(sh.ry * ky).toFixed(1)}" fill="none" stroke="${stroke}" stroke-width="3"/>`;
    return `<polygon points="${sh.points.map((p) => `${X(p.x)},${Y(p.y)}`).join(" ")}" fill="none" stroke="${stroke}" stroke-width="3"/>`;
  };
  const shapes = [
    `<rect x="${b.box.x}" y="${b.box.y}" width="${b.box.w}" height="${b.box.h}" fill="none" stroke="#00a0ff" stroke-width="2" stroke-dasharray="10 8"/>`,
    ...(t.spec.outline ? [svgShape(t.spec.outline, "#ff2020")] : []),
    ...t.spec.cuts.map((c) => svgShape(c, "#ff2020")),
  ];
  const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${b.width}" height="${b.height}">${shapes.join("")}</svg>`);
  const photo = await sharp(await fetchImage(b.url)).resize(b.width, b.height, { fit: "fill" }).toBuffer();
  return sharp(photo).composite([{ input: svg }]).resize({ width: 1024, height: 1024, fit: "inside" }).png().toBuffer();
}

/** The tool's answer for a phôi change: the khuôn's phôi, the products moved to the new default and a picture of it. */
async function blankAnswer(t: CtPrintTemplate, products: string[], note: string) {
  const first = t.spec.blanks[0];
  const png = first ? await blankPreview(t, first).catch(() => null) : null;
  const preview = png ? await ctUpload(ctLibraryPath(t.user_id ?? "shared", null, "blank-preview", "image/png"), png, "image/png").catch(() => null) : null;
  return json({
    template_id: t.id,
    name: t.name,
    blanks: templateSummary(t).blanks,
    productsUpdated: products,
    ...(preview ? { preview } : {}),
    next: `${note} view_image preview: the default phôi with the khuôn's cut line (red) where its box (blue dashed) puts the sheet — the red line must sit exactly on the piece's edge, else set_template_blank with a corrected box. Then make_product_mockups again (productsUpdated already show this phôi; a product kept on its own phôi needs char_remake_product).`,
  });
}

/** Layers whose pictures are given as urls (image_url / image_urls): each saved as a library clipart, then asset_ids. */
async function layerPictures(db: PrintDb, owner: string, raw: unknown): Promise<unknown> {
  if (!Array.isArray(raw)) return raw;
  const out: unknown[] = [];
  for (const l of raw) {
    const o = l && typeof l === "object" ? (l as Record<string, unknown>) : null;
    const urls = o ? (Array.isArray(o.image_urls) ? o.image_urls : typeof o.image_url === "string" ? [o.image_url] : []).map(str).filter(Boolean) : [];
    if (!o || !urls.length) {
      out.push(l);
      continue;
    }
    const ids: string[] = [];
    for (const u of urls.slice(0, 30)) {
      if (!/^https:\/\//.test(u)) throw new Error(`image_url: an https picture url (${u})`);
      const c = await insertClipart(db, owner, { categoryId: null, parentId: null, rendition: false, name: str(o.name).slice(0, 120) || "Artwork", spec: "", tags: [], source: "upload", meta: {}, generationId: null, data: await fetchImage(u) });
      ids.push(c.id);
    }
    out.push({ ...o, asset_ids: [...(Array.isArray(o.asset_ids) ? o.asset_ids : []), ...ids] });
  }
  return out;
}

/** The agent's layers → regions + items (throws a message the agent can act on). */
async function buildLayers(db: PrintDb, productId: string, spec: CtPrintSpec, raw: unknown, start: number): Promise<{ regions: CtRegion[]; items: CtRegionItem[] }> {
  if (!Array.isArray(raw) || !raw.length) throw new Error(`"layers" must be a non-empty array. ${LAYERS_DOC}`);
  const wanted = [...new Set(raw.flatMap((l) => (Array.isArray((l as LayerArg).asset_ids) ? ((l as LayerArg).asset_ids as unknown[]).map(str) : [])))];
  const { data: found } = wanted.length ? await db.from(CT_TABLES.assets).select("id,name").in("id", wanted.filter((x) => UUID.test(x))).returns<Array<Pick<CtAsset, "id" | "name">>>() : { data: [] };
  const known = new Set((found ?? []).map((a) => a.id));
  const missing = wanted.filter((x) => !known.has(x));
  if (missing.length) throw new Error(`Unknown asset ids: ${missing.join(", ")} — use list_cliparts ids`);

  const regions: CtRegion[] = [];
  const items: CtRegionItem[] = [];
  raw.forEach((value, i) => {
    const l = value as LayerArg;
    const type = str(l.type);
    const name = str(l.name) || `${type || "layer"} ${i + 1}`;
    const box: CtShape = { type: "rect", x: num(l.x, 0), y: num(l.y, 0), w: Math.max(1, num(l.w, spec.width / 3)), h: Math.max(1, num(l.h, spec.height / 3)), radius: 0 };
    const ids = Array.isArray(l.asset_ids) ? (l.asset_ids as unknown[]).map(str).filter(Boolean) : [];
    const id = newId();
    const order = start + i;
    const addItems = () =>
      ids.forEach((assetId, k) => items.push({ id: newId(), region_id: id, asset_id: assetId, transform: { offsetX: 0, offsetY: 0, scale: 1, rotation: num(l.rotation, 0) }, is_default: k === 0, sort_order: k }));
    if (type === "clipart") {
      if (!ids.length) throw new Error(`Layer "${name}": clipart needs asset_ids`);
      const config = defaultRegionConfig("image");
      config.clip = false;
      config.image.label = str(l.label) || name;
      regions.push({ id, product_id: productId, name, kind: "image", shape: box, config, sort_order: order });
      addItems();
    } else if (type === "fill") {
      if (!ids.length) throw new Error(`Layer "${name}": fill needs asset_ids`);
      const zoneId = str(l.zone) || "sheet";
      const zone = spec.zones.find((z) => z.id === zoneId);
      if (zoneId !== "sheet" && !zone) throw new Error(`Layer "${name}": no zone "${zoneId}" — zones: ${spec.zones.map((z) => z.id).join(", ") || "none (use \"sheet\")"}`);
      const shape: CtShape = zone?.shape ?? spec.outline ?? { type: "rect", x: 0, y: 0, w: spec.width, h: spec.height, radius: 0 };
      const config = defaultRegionConfig("image");
      config.image.label = str(l.label) || name;
      config.fill = { mode: str(l.mode) === "tile" ? "tile" : "cover", tile: Math.max(8, num(l.tile, 256)), ...(zone ? { zone: zone.id } : {}) };
      if (l.print_only === true) config.printOnly = true;
      regions.push({ id, product_id: productId, name, kind: "image", shape, config, sort_order: order });
      addItems();
    } else if (type === "text") {
      const config = defaultRegionConfig("text");
      const text = str(l.text);
      const font = str(l.font);
      config.text = {
        ...config.text,
        mode: l.editable === true ? "input" : "fixed",
        label: str(l.label) || name,
        defaultText: text,
        placeholder: text,
        maxChars: Math.max(1, Math.round(num(l.max_chars, Math.max(12, text.length)))),
        fontFamily: font || CT_FONTS[1].family,
        fontSize: num(l.font_size, Math.round(box.h * 0.8)),
        color: /^#[0-9a-f]{6}$/i.test(str(l.color)) ? str(l.color) : config.text.color,
        uppercase: false,
      };
      regions.push({ id, product_id: productId, name, kind: "text", shape: box, config, sort_order: order });
    } else if (type === "photo") {
      const config = defaultRegionConfig("photo");
      config.photo.label = str(l.label) || "Upload your photo";
      const refs = (Array.isArray(l.styles) ? l.styles : []).map((x) => (UUID.test(str(x)) ? aiStyleRef(str(x)) : str(x))).filter(isAiStyleRef);
      const def = str(l.default_style);
      if (refs.length) config.photo = withAiStyles(config.photo, refs, isAiStyleRef(def) ? def : UUID.test(def) ? aiStyleRef(def) : undefined);
      // Name only (2026-11-17): the customer types a name, the AI style draws it — no upload.
      if (str(l.input) === "name") config.photo = { ...config.photo, input: "name", mode: "ai", fit: "contain", fadeCrop: false, label: str(l.label) || "Name" };
      // The typed-name field (2026-11-26): its label (name-only zone: the layer's label), hint and length.
      if (str(l.input) === "name" || l.max_chars !== undefined || l.placeholder !== undefined || l.name_label !== undefined) {
        const base = photoNameConfig(config.photo);
        config.photo.name = photoNameConfig({
          name: {
            ...base,
            ...(str(l.name_label) ? { label: str(l.name_label) } : {}),
            ...(typeof l.placeholder === "string" ? { placeholder: l.placeholder.slice(0, 200) } : {}),
            ...(l.max_chars !== undefined ? { maxChars: Number(l.max_chars) } : {}),
          },
        });
      }
      // Several photos in this one zone (CtPhotoConfig.multi, 2026-12-01).
      if (l.multi === true && config.photo.input !== "name") config.photo = { ...config.photo, multi: true, ...(Number(l.max_photos) > 0 ? { maxPhotos: Math.min(CT_PHOTO_MULTI_MAX, Math.round(Number(l.max_photos))) } : {}), ...(l.exact_count === true ? { exactPhotos: true } : {}) };
      // The cropped-edge fade off (CtPhotoConfig.noFade, 2026-12-01).
      if (l.fade === false && config.photo.input !== "name") config.photo = { ...config.photo, noFade: true, fadeCrop: false };
      const shape: CtShape = str(l.shape) === "ellipse" ? { type: "ellipse", cx: box.x + box.w / 2, cy: box.y + box.h / 2, rx: box.w / 2, ry: box.h / 2 } : box;
      regions.push({ id, product_id: productId, name, kind: "photo", shape, config, sort_order: order });
    } else {
      throw new Error(`Layer "${name}": unknown type "${type}". ${LAYERS_DOC}`);
    }
  });
  return { regions, items };
}

/** The sheet layers are placed on: the artwork's khuôn on its base (loadArtwork), else its plain canvas. */
function specOf(b: ArtworkBundle | null): CtPrintSpec {
  if (!b) throw new Error("No such artwork");
  if (b.spec) return b.spec;
  const main = b.assets.find((a) => a.id === b.product.main_asset_id);
  return normalizePrintSpec({ width: main?.width ?? 1000, height: main?.height ?? 1000 });
}

async function saveLayers(db: PrintDb, productId: string, frame: CtRegion | null, built: { regions: CtRegion[]; items: CtRegionItem[] }): Promise<void> {
  const regions = frame ? [frame, ...built.regions] : built.regions;
  const { error } = await db.rpc("ct_save_design", { p_product_id: productId, p_regions: regions.map((r, i) => ({ ...r, sort_order: i })), p_items: built.items });
  if (error) throw new Error(error.message);
}

/**
 * An artwork's layers changed: one more revision, as the editor's save does (handlers.ts withArtworkRevision), so its
 * products show "Có bản artwork mới" and sync_product_from_artwork has something to take (2026-11-20: MCP edits left
 * the revision at 0 — the products never looked outdated).
 */
async function bumpArtworkRevision(db: PrintDb, artworkId: string): Promise<void> {
  const { data } = await db.from(CT_TABLES.products).select("config").eq("id", artworkId).maybeSingle<{ config: Record<string, unknown> | null }>();
  if (!data) return;
  const cfg = normalizeProductConfig(data.config);
  if (cfg.artworkLink) return;
  await db.from(CT_TABLES.products).update({ config: { ...(data.config ?? {}), artworkRevision: cfg.artworkRevision + 1 } }).eq("id", artworkId);
}

/** Who the mockups are made as: the signed-in editor, or (agent) the product's owner. */
async function sessionFor(ctx: CtMcpContext, ownerId: string | null): Promise<CtSession> {
  if (ctx.caller === "user") {
    const { data } = await ctx.db.auth.getUser();
    if (!data.user) throw new Error("Not signed in");
    return { supabase: ctx.db as CtSession["supabase"], user: data.user };
  }
  if (!ctx.service || !ownerId) throw new Error("The product has no owner");
  return serviceSession(ctx.service, ownerId);
}

/** make_product_blank's background drawings, by product (this process only — a restart forgets them; the phôi itself is saved). */
const BLANK_JOBS = new Map<string, { status: "running" | "done" | "failed"; error: string }>();

const editorUrl = (id: string) => `${siteUrl()}${CT_CONFIG.basePath}/${id}`;

export const CT_MCP_PRINT_TOOLS: CtMcpTool[] = [
  {
    name: "list_ai_styles",
    description:
      "AI photo styles of the global library: the customer's uploaded photo is redrawn in the style they pick (GPT Image 2.5, ~30–60 s). Each has a demo picture (the style on a sample pet photo) — view_image it to choose. Offer them on a photo zone: create_artwork_product / set_artwork_layers photo layer \"styles\": [ref, …].",
    inputSchema: { type: "object", properties: {} },
    callers: ["agent", "user"],
    run: async (ctx) => {
      const { data, error } = await ctx.db.from(CT_TABLES.aiStyles).select("id,name,prompt,params").order("sort_order").order("created_at").returns<Array<{ id: string; name: string; prompt: string; params: Partial<CtAiStyleParams> | null }>>();
      if (error) throw new Error(error.message);
      return json({
        styles: (data ?? []).map((r) => {
          const p = normalizeAiStyleParams(r.params);
          return { id: r.id, ref: aiStyleRef(r.id), name: r.name, demoUrl: p.demoUrl || null, prompt: r.prompt, aspect: p.aspect, askName: aiStyleAsksName(p, r.prompt), ...(p.setId ? { madeForSet: p.setId } : {}), ...(p.refUrls.length ? { refUrls: p.refUrls } : {}) };
        }),
      });
    },
  },
  {
    name: "update_ai_style",
    description:
      `Change an AI photo style of the library (list_ai_styles id): its prompt (≤ ${CT_AI_STYLE_PROMPT_MAX} characters, takes effect for customers at once; [NAME] in it = the name the customer types), name, output shape, ask-name, remove_background, ref_urls (style reference pictures, ≤ 4 — our own urls: upload_image first; [] = none). Only the fields given change. A signed-in user changes only their own styles (admins all). Ask-name / name reach the store when the product is deployed again. Figures of a khuôn with 2+ safe areas in the photo zone (a doll's front + back) are centred on their areas by the server — no setting.`,
    inputSchema: {
      type: "object",
      properties: {
        style_id: { type: "string", description: "From list_ai_styles (id, not the ai: ref)." },
        name: { type: "string", description: "Customer-facing name." },
        prompt: { type: "string", description: "The whole prompt." },
        aspect: { type: "string", description: `Output shape: ${CT_AI_STYLE_ASPECTS.map((x) => x.id).join(" | ")} ("auto" = the photo's shape). Said in the prompt and the picture padded to it exactly — pick the shape of the artwork / print area it fills.` },
        ask_name: { type: "boolean", description: "true = the customer types a name in the photo dialog, added at the end of the prompt as \"Name: …\" (nothing when empty)." },
        remove_background: { type: "boolean", description: "true = the subject is cut out (the dialog's \"Remove background\" tick); false = the AI picture is kept whole, backdrop included." },
        ref_urls: { type: "array", items: { type: "string" }, description: "Style reference pictures (our own urls, upload_image), given whole." },
      },
      required: ["style_id"],
    },
    callers: ["agent", "user"],
    run: async (ctx, args) => {
      const id = str(args.style_id).replace(/^ai:/, "");
      const { data: row, error: readError } = await ctx.db.from(CT_TABLES.aiStyles).select("id,user_id,name,prompt,params").eq("id", id).maybeSingle<{ id: string; user_id: string | null; name: string; prompt: string; params: Partial<CtAiStyleParams> | null }>();
      if (readError) throw new Error(readError.message);
      if (!row) throw new Error(`Không có style ${id}`);
      // The service client skips RLS: a signed-in user changes their own styles only (the page's rule, ai-styles.ts).
      if (ctx.caller === "user" && !ctx.admin && row.user_id !== ctx.userId) throw new Error("Chỉ người tạo style hoặc admin mới được sửa");
      const refs = Array.isArray(args.ref_urls) ? args.ref_urls.map(String).map((u) => u.trim()).filter(Boolean) : null;
      if (refs && refs.length > 4) throw new Error("Tối đa 4 ảnh tham chiếu");
      if (refs?.some((u) => !isOwnUploadUrl(u))) throw new Error("ref_urls phải là ảnh trên kho của FlexiPrint — upload_image trước");
      const patch: { name?: string; prompt?: string; params: CtAiStyleParams } = {
        params: normalizeAiStyleParams({
          ...normalizeAiStyleParams(row.params),
          ...(isAiStyleAspect(args.aspect) ? { aspect: args.aspect } : {}),
          ...(typeof args.ask_name === "boolean" ? { askName: args.ask_name } : {}),
          ...(typeof args.remove_background === "boolean" ? { removeBackground: args.remove_background } : {}),
          ...(refs ? { refUrls: refs } : {}),
        }),
      };
      if (args.aspect !== undefined && !isAiStyleAspect(args.aspect)) throw new Error(`aspect phải là một trong: ${CT_AI_STYLE_ASPECTS.map((x) => x.id).join(", ")}`);
      const name = str(args.name).trim();
      if (name) patch.name = name.slice(0, 80);
      const prompt = str(args.prompt).trim();
      if (prompt) {
        if (prompt.length > CT_AI_STYLE_PROMPT_MAX) throw new Error(`Prompt dài ${prompt.length} ký tự, tối đa ${CT_AI_STYLE_PROMPT_MAX}`);
        patch.prompt = prompt;
      }
      const { data, error } = await ctx.db.from(CT_TABLES.aiStyles).update(patch).eq("id", id).select("id,name,prompt,params").maybeSingle<{ id: string; name: string; prompt: string; params: Partial<CtAiStyleParams> | null }>();
      if (error) throw new Error(error.message);
      if (!data) throw new Error("Không có quyền sửa style này");
      // Like the page (ai-styles.ts updateAiStyle): the templates on the CDN carry whether a style asks the name.
      void import("../template-cdn").then((m) => m.syncAllTemplateCdnLater());
      const p = normalizeAiStyleParams(data.params);
      return json({ id: data.id, ref: aiStyleRef(data.id), name: data.name, promptLength: data.prompt.length, aspect: p.aspect, askName: aiStyleAsksName(p, data.prompt), removeBackground: p.removeBackground, refUrls: p.refUrls });
    },
  },
  {
    name: "list_print_templates",
    description: "Khuôn in: the pieces products are printed on (ornament, tile, poster, sticker, all-over-print trousers…): sheet px, cut line, safe zone (main elements must stay inside), holes, named zones (fills), sizes.",
    inputSchema: { type: "object", properties: {} },
    callers: ["agent", "user"],
    run: async (ctx) => {
      const { data, error } = await ctx.db.from(CT_TABLES.printTemplates).select("*").order("sort_order").order("created_at").returns<CtPrintTemplate[]>();
      if (error) throw new Error(error.message);
      return json({ templates: (data ?? []).map((t) => templateSummary(templateRow(t))) });
    },
  },
  {
    name: "get_print_template",
    description: "One khuôn in in full (shapes as stored: rect {x,y,w,h,radius}, ellipse {cx,cy,rx,ry}, polygon {points}).",
    inputSchema: { type: "object", properties: { template_id: { type: "string", description: "From list_print_templates." } }, required: ["template_id"] },
    callers: ["agent", "user"],
    run: async (ctx, args) => {
      const t = await templateOf(ctx.db, args.template_id);
      return json({ ...templateSummary(t), spec: t.spec });
    },
  },
  {
    name: "create_print_template",
    description:
      "Make a new khuôn in from the piece's REAL size when no khuôn of list_print_templates fits the product the editor describes (a 120 × 40 cm rug, a 30 × 40 cm canvas…) — never stretch a small khuôn: a 1024 px picture printed on a rug is blurred. kind 'flat' = a fixed rectangle (rounded corners), 'cut' = die-cut along the artwork (acrylic, sticker). dpi: 300 for small hard goods (≤ 30 cm), 150 for big soft ones (rugs, blankets, flags). → the template id; set it as brief.product.templateId.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Vietnamese name with the size: \"Thảm bếp dài 120×40 cm (47.2×15.7″)\"." },
        kind: { type: "string", description: "flat | cut" },
        width_mm: { type: "number", description: "The finished piece's width, mm (23.6 in = 600 mm)." },
        height_mm: { type: "number", description: "Its height, mm." },
        dpi: { type: "number", description: "300 (small) or 150 (big). Default by size." },
        corner_mm: { type: "number", description: "Rounded corners of the cut line (flat)." },
        bleed_mm: { type: "number", description: "Artwork past the cut line (flat; a rug's bound edge ~10)." },
        safe_mm: { type: "number", description: "Main elements stay this far inside the cut line (default 5 % of the short side)." },
        hole: { type: "object", description: "{ diameter_mm, from_top_mm } a round hanging hole at the top centre (an ornament)." },
        notes: { type: "string", description: "Vietnamese notes for the editor (what is printed, edges)." },
        task_id: { type: "string", description: "Agent: the task it is for (its user owns the khuôn)." },
      },
      required: ["name", "kind", "width_mm", "height_mm"],
    },
    callers: ["agent", "user"],
    run: async (ctx, args) => {
      const w = Number(args.width_mm);
      const h = Number(args.height_mm);
      if (!(w > 5 && h > 5 && w < 5000 && h < 5000)) throw new Error("width_mm / height_mm: the piece's size in mm (5–5000)");
      const kind = args.kind === "cut" ? "cut" : "flat";
      const dpi = Number(args.dpi) > 0 ? Math.min(600, Math.max(72, Math.round(Number(args.dpi)))) : Math.max(w, h) > 300 ? 150 : 300;
      const hole = args.hole && typeof args.hole === "object" ? (args.hole as Record<string, unknown>) : null;
      const spec = sizedTemplateSpec({
        widthMm: w,
        heightMm: h,
        dpi,
        kind,
        cornerMm: Number(args.corner_mm) || 0,
        bleedMm: Number(args.bleed_mm) || 0,
        ...(Number(args.safe_mm) > 0 ? { safeMm: Number(args.safe_mm) } : {}),
        hole: hole && Number(hole.diameter_mm) > 0 ? { diameterMm: Number(hole.diameter_mm), fromTopMm: Number(hole.from_top_mm) || Number(hole.diameter_mm) } : null,
        notes: str(args.notes),
      });
      const owner = await ownerOf(ctx, args, null);
      const { data, error } = await ctx.db.from(CT_TABLES.printTemplates).insert({ user_id: owner, name: str(args.name).slice(0, 120) || `Khuôn ${w}×${h} mm`, kind, spec, sort_order: 100 }).select("*").single<CtPrintTemplate>();
      if (error || !data) throw new Error(error?.message ?? "Không lưu được khuôn");
      return json({ ...templateSummary(templateRow(data)), next: "brief.product.templateId = this id (char_update_brief)." });
    },
  },
  {
    name: "add_template_blank",
    description:
      "Khuôn in: add a phôi (a photo of the blank piece, nothing printed) to a khuôn from a picture url — a picture the editor attached in the chat, a photo of the real blank. It must be shot straight on (front face only, no thickness / side visible, plain even backdrop). The box (where the sheet sits on the photo) is found on it; pass box to set it yourself. default (true) = it becomes the first phôi, the one every product on the khuôn gets (Xem trước, mockups). → the khuôn's phôi + a picture with the cut line drawn on it: view it.",
    inputSchema: {
      type: "object",
      properties: {
        template_id: { type: "string", description: "From list_print_templates." },
        url: { type: "string", description: "The picture (https)." },
        name: { type: "string", description: "Vietnamese name, e.g. \"Phôi sứ trắng chụp thẳng\"." },
        default: { type: "boolean", description: "Make it the khuôn's first phôi (default true)." },
        box: { type: "object", description: "{x, y, w, h} — the sheet on the photo, photo px (omit = found on the photo)." },
        task_id: { type: "string", description: "Agent: the task it is for (its user stores the photo)." },
      },
      required: ["template_id", "url"],
    },
    callers: ["agent", "user"],
    run: async (ctx, args) => {
      const t = await templateOf(ctx.db, args.template_id);
      const url = str(args.url);
      if (!/^https?:\/\//.test(url)) throw new Error("url: an https picture url");
      const owner = await ownerOf(ctx, args, t.user_id);
      const added = await addTemplateBlank(ctx.db, owner, t, await fetchImage(url), str(args.name).slice(0, 120) || "Phôi", false);
      let blank = added.spec.blanks[added.spec.blanks.length - 1];
      let current = added;
      const box = boxArg(args.box, blank);
      if (box) {
        blank = { ...blank, box };
        current = (await saveTemplateBlanks(ctx.db, current, current.spec.blanks.map((b) => (b.id === blank.id ? blank : b)))).template;
      }
      if (args.default === false) return blankAnswer(current, [], `Added phôi ${blank.id} (not the default).`);
      const r = await setDefaultBlank(ctx.db, current, blank.id);
      return blankAnswer(r.template, r.products, `Phôi ${blank.id} is now the default.`);
    },
  },
  {
    name: "set_template_blank",
    description:
      "Khuôn in: change one phôi of a khuôn (get_print_template → blanks[].id): default true = make it the first one (every product on the khuôn gets it), box = where the sheet sits on its photo ({x, y, w, h} photo px — fix it when the cut line misses the piece's edge), detect true = find the box on the photo again, name, remove true = delete it from the khuôn. Products on the khuôn that showed one of its phôi move to the new default by themselves. → the khuôn's phôi + a picture of the default one with the cut line drawn: view it.",
    inputSchema: {
      type: "object",
      properties: {
        template_id: { type: "string", description: "From list_print_templates." },
        blank_id: { type: "string", description: "get_print_template blanks[].id" },
        default: { type: "boolean", description: "true = make it the first phôi." },
        box: { type: "object", description: "{x, y, w, h} in the phôi photo's px." },
        detect: { type: "boolean", description: "true = find the box on the photo again." },
        name: { type: "string", description: "A new name." },
        remove: { type: "boolean", description: "true = delete this phôi from the khuôn." },
      },
      required: ["template_id", "blank_id"],
    },
    callers: ["agent", "user"],
    run: async (ctx, args) => {
      const t = await templateOf(ctx.db, args.template_id);
      const id = str(args.blank_id);
      const old = t.spec.blanks.find((b) => b.id === id);
      if (!old) throw new Error(`No phôi ${id} on this khuôn — get_print_template blanks: ${t.spec.blanks.map((b) => b.id).join(", ") || "none"}`);
      if (args.remove === true) {
        const r = await saveTemplateBlanks(ctx.db, t, t.spec.blanks.filter((b) => b.id !== id));
        return blankAnswer(r.template, r.products, `Removed phôi ${id}.`);
      }
      let next: CtPrintBlank = { ...old, ...(str(args.name) ? { name: str(args.name).slice(0, 120) } : {}) };
      if (args.detect === true) {
        const { sceneForBlank } = await import("../product-mockups");
        const scene = await sceneForBlank(await fetchImage(old.url), old.url, t.spec);
        next = { ...next, box: scene.box };
      }
      const box = boxArg(args.box, old);
      if (box) next = { ...next, box };
      const list = t.spec.blanks.map((b) => (b.id === id ? next : b));
      const r = await saveTemplateBlanks(ctx.db, t, args.default === true ? [next, ...list.filter((b) => b.id !== id)] : list);
      return blankAnswer(r.template, r.products, `Saved phôi ${id}.`);
    },
  },
  {
    name: "delete_print_template",
    description:
      "Delete a khuôn in made by mistake (a duplicate, a test). Refused while a product or a bộ uses it (the answer lists them) — move those to another khuôn first. Ask the editor before deleting a khuôn you did not make in this task.",
    inputSchema: { type: "object", properties: { template_id: { type: "string", description: "From list_print_templates." } }, required: ["template_id"] },
    callers: ["agent", "user"],
    run: async (ctx, args) => {
      const t = await templateOf(ctx.db, args.template_id);
      // The service client skips RLS: a signed-in user deletes their own khuôn only (print-templates.ts deleteTemplate's rule).
      if (ctx.caller === "user" && !ctx.admin && t.user_id !== ctx.userId) throw new Error("Chỉ người tạo khuôn hoặc admin mới được xoá");
      const [{ data: products }, { data: sets }] = await Promise.all([
        ctx.db.from(CT_TABLES.products).select("id, name").eq("config->print->>templateId", t.id).limit(20).returns<Array<{ id: string; name: string }>>(),
        ctx.db.from(CT_TABLES.charProjects).select("id, name").eq("brief->product->>templateId", t.id).limit(20).returns<Array<{ id: string; name: string }>>(),
      ]);
      if (products?.length || sets?.length) return json({ deleted: false, template_id: t.id, name: t.name, usedBy: { products: products ?? [], sets: sets ?? [] }, message: "In use — not deleted." });
      const { error, count } = await ctx.db.from(CT_TABLES.printTemplates).delete({ count: "exact" }).eq("id", t.id);
      if (error) throw new Error(error.message);
      if (!count) throw new Error("Not deleted (only its maker or an admin may)");
      return json({ deleted: true, template_id: t.id, name: t.name });
    },
  },
  {
    name: "create_artwork_product",
    description: `Make an ARTWORK from library cliparts, FOR a product base (base_product_id from list_base_products — Teeinblue's flow): its canvas is the base's print area, it is viewed on the base (the base's khuôn, safe zone, cut and phôi are laid on it — never copied in), so it can later go on other bases too. template_id (a khuôn alone, no base) is the old way, only when no base fits. Returns the artwork id, its editor url and where each main element's visible pixels sit against the safe zone (fix outside ones with set_artwork_layers). Look at it with render_artwork; sell it with make_product_from_artwork. ${LAYERS_DOC}`,
    inputSchema: {
      type: "object",
      properties: {
        base_product_id: { type: "string", description: "From list_base_products (preferred)." },
        template_id: { type: "string", description: "Old way: a khuôn of list_print_templates when no base fits." },
        name: { type: "string", description: "Artwork name." },
        layers: { type: "array", items: { type: "object" }, description: LAYERS_DOC },
        customer_photo: ARTWORK_PHOTO_PROP,
        task_id: { type: "string", description: "Agent: the task the artwork is for (its user owns it)." },
      },
      required: ["name", "layers"],
    },
    callers: ["agent", "user"],
    run: async (ctx, args) => {
      const base = str(args.base_product_id) ? await loadBaseProduct(ctx.db, str(args.base_product_id)) : null;
      if (str(args.base_product_id) && !base) throw new Error("No such product base — list_base_products");
      if (!base && !str(args.template_id)) throw new Error("base_product_id (list_base_products) is needed");
      let product: CtProduct;
      let frame: CtRegion | null = null;
      if (base) {
        const owner = await ownerOf(ctx, args, base.user_id);
        const tpl = base.config.templateId ? await templateOf(ctx.db, base.config.templateId).catch(() => null) : null;
        product = await makeBaseArtwork(ctx.db, owner, base, tpl, str(args.name) || base.name);
      } else {
        const t = await templateOf(ctx.db, args.template_id);
        const owner = await ownerOf(ctx, args, t.user_id);
        product = await makeTemplateProduct(ctx.db, owner, t, str(args.name) || t.name);
        frame = frameRegion(product.id, productPrintOf(t));
      }
      try {
        const loaded = await loadArtwork(ctx.db, product.id);
        const built = await buildLayers(ctx.db, product.id, specOf(loaded), await layerPictures(ctx.db, product.user_id, args.layers), 1);
        await saveLayers(ctx.db, product.id, frame, built);
      } catch (e) {
        await ctx.db.from(CT_TABLES.products).delete().eq("id", product.id);
        throw e;
      }
      const customerPhoto = await saveArtworkPhoto(ctx.db, product.id, args.customer_photo);
      const bundle = await loadArtwork(ctx.db, product.id);
      return json({ artwork_id: product.id, product_id: product.id, ...(customerPhoto ? { customerPhoto } : {}), base: base ? { id: base.id, name: base.name } : null, editor: editorUrl(product.id), safeZone: bundle ? await safeReport(bundle) : [], next: "render_artwork to look at it; set_artwork_layers to fix; make_product_from_artwork {artwork_id, base_product_id} to sell it." });
    },
  },
  {
    name: "set_artwork_layers",
    description: `Replace every layer of an artwork made by create_artwork_product (an old-style khuôn layer stays). Positions are canvas px (the base's print area). ${LAYERS_DOC}`,
    inputSchema: {
      type: "object",
      properties: {
        product_id: { type: "string", description: "The artwork (from create_artwork_product)." },
        layers: { type: "array", items: { type: "object" }, description: LAYERS_DOC },
        customer_photo: ARTWORK_PHOTO_PROP,
      },
      required: ["product_id", "layers"],
    },
    callers: ["agent", "user"],
    run: async (ctx, args) => {
      const bundle = await loadArtwork(ctx.db, str(args.product_id));
      if (!bundle) throw new Error("No such artwork");
      if (bundle.product.kind === "product") throw new Error("That is a product (a snapshot of its artwork): change the artwork, then update the product from it");
      const frame = bundle.regions.find((r) => r.config.materialFrame) ?? null;
      const built = await buildLayers(ctx.db, bundle.product.id, specOf(bundle), await layerPictures(ctx.db, bundle.product.user_id, args.layers), 1);
      await saveLayers(ctx.db, bundle.product.id, frame, built);
      await bumpArtworkRevision(ctx.db, bundle.product.id);
      const customerPhoto = await saveArtworkPhoto(ctx.db, bundle.product.id, args.customer_photo);
      const next = await loadArtwork(ctx.db, bundle.product.id);
      return json({ product_id: bundle.product.id, ...(customerPhoto ? { customerPhoto } : {}), safeZone: next ? await safeReport(next) : [] });
    },
  },
  {
    name: "check_artwork",
    description: "Where each main element (placed clipart, text, photo zone) of an artwork / product sits, and whether its VISIBLE pixels are inside the safe zone (a full-canvas clipart file whose part is in the middle is inside). An artwork is checked on its base's khuôn.",
    inputSchema: { type: "object", properties: { product_id: { type: "string", description: "The product." } }, required: ["product_id"] },
    callers: ["agent", "user"],
    run: async (ctx, args) => {
      const bundle = await loadArtwork(ctx.db, str(args.product_id));
      if (!bundle) throw new Error("No such product");
      const report = await safeReport(bundle);
      return json({ product_id: bundle.product.id, sheet: bundle.spec ? { width: bundle.spec.width, height: bundle.spec.height } : null, layers: report, allInside: report.every((r) => r.inSafe) });
    },
  },
  {
    name: "render_artwork",
    description:
      'A picture of a product. mode "guides" (default): the cut line, safe zone (dashed), holes and zones drawn over; red boxes = main elements outside the safe zone. mode "print": the print file as the storefront makes it (transparent, cut to the khuôn). "options" picks the customer\'s choices by name (list_product_options), else the defaults. Text is drawn with its real font.',
    inputSchema: {
      type: "object",
      properties: {
        product_id: { type: "string", description: "The product." },
        mode: { type: "string", description: '"guides" (default) or "print".' },
        options: { type: "object", description: '{"<layer name or label>": "<option name / text>"} — e.g. {"Background": "Halloween", "Choose your slogan": "Best Friends Forever"}.' },
      },
      required: ["product_id"],
    },
    callers: ["agent", "user"],
    run: async (ctx, args) => {
      const bundle = await loadArtwork(ctx.db, str(args.product_id));
      if (!bundle) throw new Error("No such product");
      const options = args.options && typeof args.options === "object" ? (args.options as Record<string, unknown>) : {};
      const selection = selectionFromNames(bundle, Object.fromEntries(Object.entries(options).map(([k, v]) => [k, str(v)])));
      const png = await renderArtwork(bundle, selection, 1400, str(args.mode) === "print" ? "print" : "guides");
      const url = await ctUpload(ctLibraryPath(bundle.product.user_id, null, "artwork-render", "image/png"), png, "image/png");
      return { images: [{ data: png.toString("base64"), mimeType: "image/png", url }] };
    },
  },
  {
    name: "set_photo_zone",
    description:
      "Move / reshape ONE customer-photo layer (\"Ảnh khách — …\") of a product — per version: a product with versions (Red Santa / Green Elf / Sleigh) has its own photo layers in each. Without x/y/w/h → the photo layers: id, version, name, shape, box. With them → that layer becomes an ellipse (default) or rect of that box (sheet px, x/y = top-left; render_artwork shows the sheet). A face zone lies UNDER the body: the face shows where the body has no pixels (its hole / the empty head), the hat brim and collar over its edge — draw the box a little bigger than the hole. The other layers, the photo settings (styles, required, fit) and the customer's framing stay. Kept by char_remake_product (reset_zones: true goes back to the set's zones). A published product is published again. Then render_artwork that version (options {\"Choose Design\": \"<version>\"}) and look.",
    inputSchema: {
      type: "object",
      properties: {
        product_id: { type: "string", description: "The product." },
        region_id: { type: "string", description: "The photo layer's id (from the listing). Or version + label." },
        version: { type: "string", description: "The version's name (as listed), with label." },
        label: { type: "string", description: "The photo layer's customer label or name (\"Upload photo for person 1\"), with version." },
        shape: { type: "string", description: "\"ellipse\" (default) or \"rect\"." },
        x: { type: "number", description: "Box left, sheet px." },
        y: { type: "number", description: "Box top, sheet px." },
        w: { type: "number", description: "Box width." },
        h: { type: "number", description: "Box height." },
      },
      required: ["product_id"],
    },
    callers: ["agent", "user"],
    run: async (ctx, args) => {
      const bundle = await loadArtwork(ctx.db, str(args.product_id));
      if (!bundle) throw new Error("No such product");
      const mains = new Map(bundle.assets.filter((a) => a.role === "main").map((a) => [a.id, a.name]));
      const versionOf = (r: CtRegion) => (r.config.mainId ? (mains.get(r.config.mainId) ?? "") : "");
      const photos = bundle.regions.filter((r) => r.kind === "photo");
      const listing = () =>
        photos.map((r) => {
          const b = shapeBounds(r.shape);
          return { id: r.id, version: versionOf(r), name: r.name, label: r.config.photo.label, shape: r.shape.type, box: { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.w), h: Math.round(b.h) } };
        });
      const box = [args.x, args.y, args.w, args.h];
      if (box.every((v) => v === undefined)) return json({ product_id: bundle.product.id, photoLayers: listing() });
      if (!box.every((v) => typeof v === "number" && Number.isFinite(v)) || num(args.w, 0) <= 0 || num(args.h, 0) <= 0) throw new Error("x, y, w, h: numbers, w and h > 0");
      const want = str(args.label).trim().toLowerCase();
      const version = str(args.version).trim().toLowerCase();
      const target = args.region_id
        ? photos.find((r) => r.id === str(args.region_id))
        : photos.find((r) => versionOf(r).trim().toLowerCase() === version && (r.config.photo.label.toLowerCase() === want || r.name.toLowerCase().includes(want)) && want !== "");
      if (!target) return json({ error: "No such photo layer — pick one of these (region_id, or version + label).", photoLayers: listing() });
      const [x, y, w, bh] = box as number[];
      const shape: CtShape = str(args.shape) === "rect" ? { type: "rect", x, y, w, h: bh, radius: 0 } : { type: "ellipse", cx: x + w / 2, cy: y + bh / 2, rx: w / 2, ry: bh / 2 };
      const { error } = await ctx.db.from(CT_TABLES.regions).update({ shape }).eq("id", target.id);
      if (error) throw new Error(error.message);
      if (bundle.product.kind !== "product") await bumpArtworkRevision(ctx.db, bundle.product.id);
      const { data: product } = await ctx.db.from(CT_TABLES.products).select("user_id, published_version").eq("id", bundle.product.id).maybeSingle<{ user_id: string; published_version: number | null }>();
      let published = false;
      if (product?.published_version) published = (await h.publish(await serviceSession(ctx.service ?? ctx.db, product.user_id), bundle.product.id, siteUrl())).ok;
      return json({ product_id: bundle.product.id, set: { id: target.id, version: versionOf(target), name: target.name, shape }, published, next: `render_artwork {product_id, options: {<the version chooser>: "${versionOf(target)}"}} and look at the zone.` });
    },
  },
  {
    name: "make_version_thumbs",
    description:
      "The picture on each VERSION tile the customer picks first (\"Choose Design\": Red Santa / Green Elf…): every version drawn as its print with the default options, cropped close on a square, saved as the version's thumb; the version picker then shows pictures, not words. Product builds with versions make them by themselves — call this after the layers were changed by hand (or for a product built before 2026-11-04). A published product is published again so the store shows them. → made {version: url}, failed.",
    inputSchema: { type: "object", properties: { product_id: { type: "string", description: "The product." } }, required: ["product_id"] },
    callers: ["agent", "user"],
    run: async (ctx, args) => {
      const productId = str(args.product_id);
      const out = await makeVersionThumbs(ctx.db, productId);
      const { data: product } = await ctx.db.from(CT_TABLES.products).select("user_id, published_version").eq("id", productId).maybeSingle<{ user_id: string; published_version: number | null }>();
      let published = false;
      if (product?.published_version && Object.keys(out.made).length) published = (await h.publish(await serviceSession(ctx.service ?? ctx.db, product.user_id), productId, siteUrl())).ok;
      return json({ ...out, published, next: Object.keys(out.made).length ? "view_image a few of the urls." : "No versions to picture (one version, or versions off)." });
    },
  },
  {
    name: "list_product_options",
    description: "The layers of a product the customer picks in (backgrounds, hair, clothes, held items, texts…) with every option's name and which is the default — the names render_artwork / make_product_mockups take; default_picks = the design's default picks per region id (update_product samples changes them).",
    inputSchema: { type: "object", properties: { product_id: { type: "string", description: "The product." } }, required: ["product_id"] },
    callers: ["agent", "user"],
    run: async (ctx, args) => {
      const bundle = await loadArtwork(ctx.db, str(args.product_id));
      if (!bundle) throw new Error("No such product");
      return json({ product_id: bundle.product.id, name: bundle.product.name, editor: editorUrl(bundle.product.id), layers: productOptions(bundle), default_picks: normalizeProductConfig(bundle.product.config).samples });
    },
  },
  {
    name: "make_product_mockups",
    description:
      "Mockups of a PRODUCT (kind product — an artwork has none: make_product_from_artwork first, the mockups are of artwork + base), one set per entry: one AI lifestyle photo per scene (~1 min, in the background), drawn from the print (rendered on the server exactly, text in its font) laid on the product's phôi — that front picture is only the AI's reference, not a product picture. By default (vary, the product's tick 'Mỗi ảnh 1 bản custom khác nhau') a product the customer can customise gets a DIFFERENT random custom pick per scene, like the editor's Tạo mockup: version, layer options, typed names, and each photo / name-only zone filled with a sample person / a name drawn by the zone's AI style — the options you name stay fixed in every scene; the samples take ~1 min more, in the background (picks = what each scene shows). vary false = every scene from exactly those options (photo / name zones left empty). The photos are added to the product (editor → Mockups) and are what Deploy sends to Shopify. → job ids; then wait_product_mockups and view_image every photo.",
    inputSchema: {
      type: "object",
      properties: {
        product_id: { type: "string", description: "The product." },
        mockups: {
          type: "array",
          items: { type: "object" },
          description: `[{"label": "Christmas", "options": {"<layer>": "<option>"}, "scenes": ["<English: where the product is and what is around it — e.g. hanging on a decorated Christmas tree with warm bokeh lights>", {"prompt": "<a scene that copies a setting>", "refs": ["https://… pictures sent with THIS scene only"]}]}] — any number of entries and scenes (one photo per scene, no limit). A scene is a string, or a block {prompt, refs}: its refs (https urls, max ${CT_MOCKUP_BLOCK_REFS_MAX}) go with that prompt only, after the product's front picture (picture 1) — call them picture 2, 3… in the prompt; a scene with no refs gets the base's reference pictures. An entry without scenes uses the product's own blocks, else its PRODUCT BASE's scenes (get_base_mockup_prompt); none anywhere → refused (no built-in prompt). The prompt sent = the base's wrap with {product} / {scene} filled, nothing added; a base without a wrap sends each scene alone as the whole prompt.`,
        },
        save_blocks: {
          type: "array",
          items: { type: "object" },
          description: `Optional: keep these prompt blocks on THIS product (its editor's Mockups blocks, one photo each): [{"prompt": "<scene>", "refs": ["<https url>", …]}] — a block's refs (max ${CT_MOCKUP_BLOCK_REFS_MAX}) are sent with that prompt only; no refs = the base's. Used instead of the base's scenes from now on (also by the bulk "Tạo mockup"). [] = drop the product's own, back to the base's.`,
        },
        save_scenes: {
          type: "string",
          description: 'Optional, older form of save_blocks: scene prompts as one text (one per line, or split by an empty line / ---), no pictures of their own. "" = back to the base\'s.',
        },
        vary: { type: "boolean", description: "Each scene a different random custom pick (names, options, sample person / drawn name in photo zones). Default: the product's own tick (on unless turned off in its Mockups tab)." },
        task_id: { type: "string", description: "Agent: the task it is for (its user owns the mockups)." },
      },
      required: ["product_id", "mockups"],
    },
    callers: ["agent", "user"],
    run: async (ctx, args) => {
      const bundle = await loadArtwork(ctx.db, str(args.product_id));
      if (!bundle) throw new Error("No such product");
      if (bundle.product.kind !== "product") throw new Error("That is an ARTWORK: mockups are of a product (artwork + base) — make_product_from_artwork {artwork_id, base_product_id}, then make_product_mockups on the product id");
      const list = (Array.isArray(args.mockups) ? args.mockups : []).map((x) => (x && typeof x === "object" ? (x as Record<string, unknown>) : {}));
      if (!list.length) throw new Error('"mockups" must list at least one {label, options, scenes}');
      if (args.save_refs !== undefined) throw new Error("save_refs is gone (2026-11-23): reference pictures are per prompt now — save_blocks [{prompt, refs}], or refs inside a scene of mockups");
      for (const m of list) {
        const bad = badBlockRefs(m.scenes);
        if (bad) throw new Error(`mockups "${str(m.label)}": ${bad}`);
      }
      const s = await sessionFor(ctx, bundle.product.user_id);
      // The product's own prompts sent with the call are kept first (asked 2026-11-17), so these mockups use them.
      const product = await saveOwnMockupPrompt(ctx.service ?? ctx.db, bundle.product, {
        blocks: Array.isArray(args.save_blocks) ? args.save_blocks : undefined,
        scenes: typeof args.save_scenes === "string" ? args.save_scenes : undefined,
      });
      const kept = await productBlocks(ctx.service ?? ctx.db, product);
      // Each scene its own custom pick, like the editor (2026-11-25: MCP mockups of a name product had no name at all).
      const vary = (typeof args.vary === "boolean" ? args.vary : normalizeProductConfig(product.config).mockupVary) && canVaryMockups(product, bundle);
      const out: Array<{ label: string; front: string; picks?: string[]; jobs: Array<{ id: string; scene: string; status: string }> }> = [];
      for (const m of list) {
        const options = m.options && typeof m.options === "object" ? (m.options as Record<string, unknown>) : {};
        const named = Object.fromEntries(Object.entries(options).map(([k, v]) => [k, str(v)]));
        const selection = selectionFromNames(bundle, named);
        const given = mockupBlockList(m.scenes);
        const scenes = given.length ? given : kept.blocks;
        if (vary) {
          // The picks the caller named stay in every scene; the rest is random.
          const defaults = selectionFromNames(bundle, {});
          const pinned: CtSelection = Object.fromEntries(Object.entries(selection).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(defaults[k])));
          const label = str(m.label).slice(0, 60);
          const r = await variedProductMockups(s, product, bundle, { ...normalizeProductConfig(product.config).samples, ...pinned }, scenes, pinned);
          out.push({ label, front: "", picks: r.picks, jobs: r.jobs.map((j) => ({ id: j.id, scene: j.description, refs: j.refs.length, status: j.status })) });
          continue;
        }
        // With the version's own picture, like the editor's Tạo mockup (lib/compositor draws it): an artwork that IS one
        // picture (Girl Soccer blanket, 2026-11-17) gave an empty print and a blank front mockup.
        const print = await renderArtwork(bundle, selection, mockupPrintSide(bundle.spec), "print", { withMain: true });
        const label = str(m.label).slice(0, 60);
        const r = await productMockups(s, product, print, scenes, label);
        out.push({ label, front: r.front.url, jobs: r.jobs.filter((j) => j.status === "running").map((j) => ({ id: j.id, scene: j.description, refs: j.refs.length - 1, status: j.status })) });
      }
      return json({ mockups: out, scenesFrom: kept.from, next: "wait_product_mockups with the job ids, then view_image each photo (the print must be unchanged on it)." });
    },
  },
  {
    name: "make_product_blank",
    description:
      "Old-style products only (a khuôn copied into the row, no product base): draw a phôi trơn (the blank piece, nothing printed) from its khuôn in and material. On the base model the phôi is the BASE's (its preview photo / its khuôn's phôi — set on the base page; an acrylic base's per-version preview = make_version_phoi), so this refuses artworks and products made on a base. (the team's image model, ~1 min in the background) — for a product whose khuôn has no phôi of its material (char_add_product → blank null, or a glass phôi on a ceramic product). It becomes the product's phôi (Xem trước, Mockups) and the khuôn keeps it for the next product. check: true → is it done, and the product's phôi url; view_image it before make_product_mockups.",
    inputSchema: {
      type: "object",
      properties: { product_id: { type: "string", description: "The product." }, check: { type: "boolean", description: "true = only report the state." }, task_id: { type: "string", description: "Agent: the task it is for." } },
      required: ["product_id"],
    },
    callers: ["agent", "user"],
    run: async (ctx, args) => {
      const productId = str(args.product_id);
      const { data: product } = await ctx.db.from(CT_TABLES.products).select("id, user_id, config, base_product_id, kind").eq("id", productId).maybeSingle<{ id: string; user_id: string | null; config: { scene?: { url?: string } }; base_product_id: string | null; kind: string | null }>();
      if (!product) throw new Error("No such product");
      if (product.base_product_id && args.check !== true) throw new Error("This row is on a product base: its phôi is the base's (list_base_products → preview; fix it on the base page). Per-version preview of an acrylic artwork: make_version_phoi.");
      const state = BLANK_JOBS.get(productId);
      if (args.check === true || state?.status === "running")
        return json({ status: state?.status ?? "idle", error: state?.error || undefined, blank: product.config?.scene?.url || null, ...(state?.status === "running" ? { message: "still drawing — call again with check: true in ~30 s." } : {}) });
      const s = await sessionFor(ctx, product.user_id);
      BLANK_JOBS.set(productId, { status: "running", error: "" });
      void makeProductBlank(s, productId)
        .then(async (res) => {
          const body = (await res.json()) as { error?: string };
          BLANK_JOBS.set(productId, res.ok ? { status: "done", error: "" } : { status: "failed", error: body.error ?? `HTTP ${res.status}` });
        })
        .catch((e: Error) => BLANK_JOBS.set(productId, { status: "failed", error: e.message }));
      return json({ status: "running", next: "make_product_blank {product_id, check: true} in ~1 min, view_image the blank, then make_product_mockups." });
    },
  },
  {
    name: "wait_product_mockups",
    description: "Wait (up to ~1 min per call) for mockup jobs of a product → each one's status and url. \"still running\" → call again.",
    inputSchema: {
      type: "object",
      properties: { product_id: { type: "string", description: "The product." }, job_ids: { type: "array", items: { type: "string" }, description: "From make_product_mockups." } },
      required: ["product_id", "job_ids"],
    },
    callers: ["agent", "user"],
    run: async (ctx, args) => {
      const ids = (Array.isArray(args.job_ids) ? args.job_ids : []).map(str).filter((x) => UUID.test(x));
      if (!ids.length) throw new Error("job_ids is required");
      // A job lost to a restart is failed here too, else this waits on it for good.
      const read = async () => failOrphans(ctx.service ?? ctx.db, (await ctx.db.from(CT_TABLES.packImages).select("*").in("id", ids).eq("name", `mockup:${str(args.product_id)}`).returns<CtPackImage[]>()).data ?? []);
      const deadline = Date.now() + 60_000; // under the proxies' cut (Cloudflare Tunnel 100 s), as char-tools WAIT_MS
      let rows = await read();
      while (rows.some((r) => r.status === "running") && Date.now() + 4000 < deadline) {
        await new Promise((r) => setTimeout(r, 4000));
        rows = await read();
      }
      const still = rows.filter((r) => r.status === "running").length;
      return json({ jobs: rows.map((r) => ({ id: r.id, scene: r.description, status: r.status, url: r.url, error: r.error || undefined })), ...(still ? { message: `${still} still running — call again.` } : {}) });
    },
  },
];
