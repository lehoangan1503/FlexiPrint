/**
 * Product base config (ct_base_products.config, types CtBaseProductConfig) — normalised the same way in the browser
 * (base product page) and on the server (server/base-products.ts).
 */

import type { CtBaseMockup, CtBaseOption, CtBaseCut, CtBaseCutMode, CtBaseProductConfig, CtBaseScene, CtBaseScenePreset, CtBaseSource, CtBaseVariant, CtMaterialId, CtPrintArea, CtProductScene, CtSideLoss } from "../types";
import { newId } from "./geometry";
import { normalizeScene } from "./scene";
import { normalizeBaseAssembly } from "./assembly";
import { mockupRefList } from "./mockup-prompt";

/** CtBaseProductConfig.mockup (texts kept as typed — line breaks split the scenes). */
export function normalizeBaseMockup(raw: unknown): CtBaseMockup {
  const m = raw && typeof raw === "object" ? (raw as Partial<Record<keyof CtBaseMockup, unknown>>) : {};
  return {
    scenes: typeof m.scenes === "string" ? m.scenes : "",
    wrap: typeof m.wrap === "string" ? m.wrap : "",
    refs: mockupRefList(m.refs),
    sizeCharts: mockupRefList(m.sizeCharts),
  };
}

const MATERIALS: CtMaterialId[] = ["none", "acrylic_white", "acrylic_clear", "glass_clear", "ceramic_gloss", "ceramic_matte", "aluminum", "wood"];

function str(v: unknown, max: number): string {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}

function num(v: unknown, lo: number, hi: number, dflt: number): number {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : dflt;
}

function uuidOrNull(v: unknown): string | null {
  return typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v) ? v : null;
}

/** What a piece of `material` is cut like when the base says nothing: acrylic / wood along the art, a khuôn when it has one. */
export function defaultBaseCut(material: CtMaterialId, templateId: string | null): CtBaseCut {
  const alpha = material.startsWith("acrylic") || material === "wood";
  const mode: CtBaseCutMode = alpha ? "alpha" : templateId ? "khuon" : "none";
  return { mode, borderMm: alpha ? 2.5 : 0, silhouette: true, hole: alpha, holeSize: 9 };
}

function normalizeCut(raw: unknown, material: CtMaterialId, templateId: string | null): CtBaseCut {
  const d = defaultBaseCut(material, templateId);
  if (!raw || typeof raw !== "object") return d;
  const c = raw as Partial<Record<keyof CtBaseCut, unknown>>;
  const mode: CtBaseCutMode = c.mode === "khuon" || c.mode === "alpha" || c.mode === "none" ? c.mode : d.mode;
  const f = (v: unknown, lo: number, hi: number, dflt: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : dflt);
  return {
    mode,
    borderMm: f(c.borderMm, 0, 20, d.borderMm),
    // Every print file carries its silhouette (2026-11-10: "file in ra luôn phải có silhouette") — no switch.
    silhouette: true,
    hole: typeof c.hole === "boolean" ? c.hole : d.hole,
    holeSize: f(c.holeSize, 3, 30, d.holeSize),
  };
}

function money(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null;
}

function normalizeVariants(raw: unknown): CtBaseVariant[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((v): v is Record<string, unknown> => !!v && typeof v === "object")
    .map(
      (v): CtBaseVariant => ({
        id: str(v.id, 64) || newId(),
        size: str(v.size, 120),
        color: str(v.color, 80),
        colorHex: /^#[0-9a-f]{3,8}$/i.test(str(v.colorHex, 9)) ? str(v.colorHex, 9) : null,
        sku: str(v.sku, 160),
        cost: money(v.cost),
        weightG: money(v.weightG),
        printArea: str(v.printArea, 120),
        printWidth: typeof v.printWidth === "number" && v.printWidth > 0 ? num(v.printWidth, 1, 30000, 1000) : null,
        printHeight: typeof v.printHeight === "number" && v.printHeight > 0 ? num(v.printHeight, 1, 30000, 1000) : null,
      }),
    )
    .slice(0, 500);
}

/**
 * CtBaseProductConfig.options (2026-11-24): ≤ 3 rows, names ≤ 60, values ≤ 120 chars, ≤ 100 per row. Values are kept
 * as typed except blanks and repeats (case-insensitive), so the base page can hold a value being typed only after save.
 */
export function normalizeBaseOptions(raw: unknown): CtBaseOption[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((o): o is Record<string, unknown> => !!o && typeof o === "object")
    .map((o): CtBaseOption => {
      const seen = new Set<string>();
      const values = (Array.isArray(o.values) ? o.values : [])
        .map((v) => str(v, 120))
        .filter((v) => v && !seen.has(v.toLowerCase()) && !!seen.add(v.toLowerCase()))
        .slice(0, 100);
      return { id: str(o.id, 64) || newId(), name: str(o.name, 60), values };
    })
    .filter((o) => o.name || o.values.length)
    .slice(0, 3);
}

function normalizeSource(raw: unknown): CtBaseSource | null {
  if (!raw || typeof raw !== "object") return null;
  const s = raw as Partial<Record<keyof CtBaseSource, unknown>>;
  const provider = s.provider === "printbelle" || s.provider === "merchize" || s.provider === "printway" ? s.provider : null;
  const catalogId = str(s.catalogId, 120);
  if (!provider || !catalogId) return null;
  return {
    provider,
    catalogId,
    via: s.via === "teeinblue" || s.via === "printway" ? s.via : "printbelle",
    teeinblueId: typeof s.teeinblueId === "number" && Number.isFinite(s.teeinblueId) ? s.teeinblueId : null,
    importedAt: str(s.importedAt, 40),
    photos: Array.isArray(s.photos) ? s.photos.filter((u): u is string => typeof u === "string" && /^https?:\/\//.test(u)).slice(0, 12) : [],
    links: (Array.isArray(s.links) ? s.links : [])
      .map((l) => (l && typeof l === "object" ? (l as Partial<Record<"label" | "url", unknown>>) : {}))
      .filter((l): l is { label: string; url: string } => typeof l.url === "string" && /^https:\/\//.test(l.url) && typeof l.label === "string")
      .slice(0, 12)
      .map((l) => ({ label: l.label.slice(0, 160), url: l.url.slice(0, 500) })),
    ...(str(s.khuonIssue, 500) ? { khuonIssue: str(s.khuonIssue, 500) } : {}),
    ...(s.phoi && typeof s.phoi === "object" && normalizeScene(s.phoi as Partial<CtProductScene>).url ? { phoi: normalizeScene(s.phoi as Partial<CtProductScene>) } : {}),
  };
}

export function normalizeBaseConfig(raw: unknown): CtBaseProductConfig {
  const c = raw && typeof raw === "object" ? (raw as Partial<Record<keyof CtBaseProductConfig, unknown>>) : {};
  const areas = Array.isArray(c.printAreas) ? c.printAreas : [];
  const ful = c.fulfillment && typeof c.fulfillment === "object" ? (c.fulfillment as Partial<Record<string, unknown>>) : {};
  const material: CtMaterialId = MATERIALS.includes(c.material as CtMaterialId) ? (c.material as CtMaterialId) : "none";
  const templateId = uuidOrNull(c.templateId);
  return {
    description: str(c.description, 20000),
    productType: str(c.productType, 120),
    material,
    options: normalizeBaseOptions(c.options),
    priceTableId: uuidOrNull(c.priceTableId),
    templateId,
    noKhuon: c.noKhuon === true && !templateId,
    printAreas: areas
      .filter((a): a is Record<string, unknown> => !!a && typeof a === "object")
      .map(
        (a): CtPrintArea => ({
          id: str(a.id, 64) || newId(),
          name: str(a.name, 60) || "Front",
          width: num(a.width, 1, 30000, 1000),
          height: num(a.height, 1, 30000, 1000),
          dpi: num(a.dpi, 1, 2400, 300),
        }),
      )
      .slice(0, 8),
    fulfillment: { provider: str(ful.provider, 80), catalogId: str(ful.catalogId, 120) },
    notes: str(c.notes, 4000),
    cut: normalizeCut(c.cut, material, templateId),
    variants: normalizeVariants(c.variants),
    source: normalizeSource(c.source),
    preview: normalizeScene(c.preview && typeof c.preview === "object" ? c.preview : null),
    previewScenes: normalizeBaseScenes(c.previewScenes),
    scenesAuto: str(c.scenesAuto, 40) || null,
    assembly: normalizeBaseAssembly(c.assembly),
    mockup: normalizeBaseMockup(c.mockup),
    image: baseImage(c.image),
  };
}

/** CtBaseProductConfig.image: an http(s) url, else null. */
export function baseImage(v: unknown): string | null {
  const u = str(v, 1000);
  return /^https?:\/\/\S+$/.test(u) ? u : null;
}

/** The picture a base is shown by: its own image; an old base without one falls back to its phôi / fulfiller photo. */
export function basePicture(b: { config: CtBaseProductConfig; template?: { blankUrl: string | null } | null }): string | null {
  return b.config.image ?? b.template?.blankUrl ?? b.config.preview.url ?? b.config.source?.photos[0] ?? null;
}

const SCENE_PRESETS: CtBaseScenePreset[] = ["home", "holiday", "minimal", "custom"];

function sideLoss(raw: unknown): CtSideLoss | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Partial<Record<keyof CtSideLoss, unknown>>;
  const v = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0);
  return { top: v(o.top), bottom: v(o.bottom), left: v(o.left), right: v(o.right) };
}

function normalizeBaseScenes(raw: unknown): CtBaseScene[] {
  if (!Array.isArray(raw)) return [];
  const out: CtBaseScene[] = [];
  for (const r of raw) {
    if (!r || typeof r !== "object") continue;
    const o = r as Partial<Record<keyof CtBaseScene, unknown>>;
    const scene = normalizeScene(o.scene && typeof o.scene === "object" ? o.scene : null);
    if (!scene.url) continue;
    out.push({
      id: str(o.id, 64) || newId(),
      preset: SCENE_PRESETS.find((p) => p === o.preset) ?? "custom",
      prompt: str(o.prompt, 1000),
      scene,
      plain: normalizeScene(o.plain && typeof o.plain === "object" ? o.plain : null),
      found: o.found === true,
      at: str(o.at, 40),
      loss: sideLoss(o.loss),
    });
  }
  return out.slice(-24);
}

