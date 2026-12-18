/**
 * Studio 3D (migration 045, asked 2026-12-14; plan: docs/plan/2026-12-14_studio-3d.md at the project root). A studio is
 * a Blender scene (a room, or a lone bed / sofa / rack); a SHOT is a camera saved on it — its Blender template is
 * rendered once by the worker (next-pc-02, step 2–3 of the plan) and every design is laid on it. A product base uses
 * one or more studios. Shared by everyone: any signed-in user lists, makes, changes and deletes (chúa thượng
 * 2026-12-14: "ai cũng làm được hết"). Web API and MCP (server/mcp/studio-tools.ts) call these same functions.
 *
 *   GET    studios[?base=id]          → { studios: CtStudio[] }   (base given: only the ones it uses, in order)
 *   POST   studios                    { name, kind?, blend_url?, glb_url?, config? } → { studio }
 *   GET    studios/:id                → CtStudioDetail (studio + shots + bases using it)
 *   PATCH  studios/:id                same fields, only those given → { studio }
 *   DELETE studios/:id                (its shots go too; bases lose the link)
 *   POST   studios/:id/shots          { name, camera, seed? } → { shot }   a saved camera
 *   PATCH  studios/:id/shots/:shot    { name?, camera?, seed? } → { shot }  (a changed camera/seed → status "new" again)
 *   DELETE studios/:id/shots/:shot
 *   PUT    base-products/:id/studios  { studio_ids: string[] } → { studios }   the base's studios, in this order
 *   POST   studios/:id/shots/:shot/duplicate  { name? } → { shot }   same camera + prompt, the ready template reused
 *   GET    studio-shots                → { shots }   every ready shot of every studio (+ studio name / config)
 *   GET    products/:id/shots          → { base: shots[], pinned: shots[] }   the product page's shots (base → product)
 *   PUT    products/:id/shots          { shot_ids } → same   the product's own pinned shots, in order
 */

import { NextResponse } from "next/server";
import { CT_TABLES } from "../config";
import { CT_STUDIO_ASSETS } from "../types/studio";
import { studioWork } from "./studio-versions";
import type { CtStudioVersion } from "../types/studio";
import type { CtStudio, CtStudioCamera, CtStudioConfig, CtStudioDetail, CtStudioEdit, CtStudioKind, CtStudioShot, CtStudioSummary } from "../types/studio";
import type { CtSession } from "./supabase";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KINDS: CtStudioKind[] = ["room", "prop"];

function jsonError(message: string, status: number): NextResponse {
  return NextResponse.json({ error: message }, { status });
}

function text(v: unknown, max: number): string {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}

function obj(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
}

function url(v: unknown): string | null | undefined {
  if (v === null || v === "") return null;
  if (typeof v !== "string") return undefined;
  const s = v.trim();
  if (!/^https?:\/\//i.test(s)) throw new Error("url phải bắt đầu bằng http(s)://");
  return s.slice(0, 1000);
}

function normalizeConfig(raw: unknown): CtStudioConfig {
  const c = obj(raw);
  const out: CtStudioConfig = {};
  for (const k of ["place", "bedstyle", "size", "fabric"] as const) {
    const v = text(c[k], 40);
    if (v) out[k] = v;
  }
  const notes = text(c.notes, 2000);
  if (notes) out.notes = notes;
  const bl = obj(c.blanket);
  const nums = (v: unknown) => Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === "number" && Number.isFinite(n) && Math.abs(n) < 1000);
  if (nums(bl.center) && nums(bl.size)) out.blanket = { center: bl.center as [number, number, number], size: bl.size as [number, number, number] };
  if (typeof c.glb_seed === "number" && Number.isInteger(c.glb_seed)) out.glb_seed = c.glb_seed;
  if (c.sun_hour !== undefined && c.sun_hour !== null && c.sun_hour !== "") {
    const h = Number(c.sun_hour);
    if (!(h >= 6 && h <= 19)) throw new Error("config.sun_hour (giờ nắng) phải trong 6–19");
    out.sun_hour = Math.round(h * 10) / 10;
  }
  if (c.jitter !== undefined && c.jitter !== null && c.jitter !== "") {
    const j = Number(c.jitter);
    if (!(j >= 0 && j <= 3)) throw new Error("config.jitter phải trong 0–3 (0 = không xê dịch)");
    out.jitter = Math.round(j * 100) / 100;
  }
  if (Array.isArray(c.seeds)) {
    const seeds = [...new Set(c.seeds.map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n < 2 ** 31))].slice(0, 100);
    if (seeds.length) out.seeds = seeds;
  }
  return out;
}

function vec3(v: unknown, key: string): [number, number, number] {
  if (!Array.isArray(v) || v.length !== 3 || !v.every((n) => typeof n === "number" && Number.isFinite(n) && Math.abs(n) < 1000))
    throw new Error(`camera.${key} cần 3 số [x, y, z] (mét)`);
  return [v[0], v[1], v[2]];
}

/** A camera as given by the web viewer or an agent; throws a Vietnamese message when it is not usable. */
export function normalizeCamera(raw: unknown): CtStudioCamera {
  const c = obj(raw);
  const position = vec3(c.position, "position");
  const target = vec3(c.target, "target");
  if (position.every((n, i) => Math.abs(n - target[i]) < 1e-3)) throw new Error("camera.position trùng camera.target");
  const lens = Number(c.lens ?? 35);
  if (!(lens >= 8 && lens <= 300)) throw new Error("camera.lens (tiêu cự mm) phải trong 8–300");
  const aspect = Number(c.aspect ?? 0.8);
  if (!(aspect >= 0.25 && aspect <= 4)) throw new Error("camera.aspect (rộng/cao) phải trong 0.25–4");
  const out: CtStudioCamera = { position, target, lens, aspect };
  if (c.up !== undefined && c.up !== null) {
    const up = vec3(c.up, "up");
    const f = [target[0] - position[0], target[1] - position[1], target[2] - position[2]];
    const fl = Math.hypot(f[0], f[1], f[2]);
    const ul = Math.hypot(up[0], up[1], up[2]);
    // up must not run along the view (it would say nothing about the roll).
    if (!(ul > 1e-3) || Math.abs((up[0] * f[0] + up[1] * f[1] + up[2] * f[2]) / (ul * fl)) > 0.999) throw new Error("camera.up phải là hướng lên của khung hình, không trùng hướng nhìn");
    out.up = [up[0] / ul, up[1] / ul, up[2] / ul].map((v) => Math.round(v * 10000) / 10000) as [number, number, number];
  }
  if (c.resolution !== undefined) {
    const r = Math.round(Number(c.resolution));
    if (!(r >= 256 && r <= 4096)) throw new Error("camera.resolution phải trong 256–4096 px");
    out.resolution = r;
  }
  if (c.macro === true) out.macro = true;
  return out;
}

function seedOf(v: unknown): number {
  const n = Number(v ?? 0);
  if (!Number.isInteger(n) || n < 0 || n >= 2 ** 31) throw new Error("seed phải là số nguyên ≥ 0");
  return n;
}

/** Studio names are unique, case-insensitive (migration 050): a clash said in words. */
function dbError(e: { code?: string; message: string }): NextResponse {
  if (e.code === "23505") return jsonError("Đã có studio trùng tên — đặt tên khác", 409);
  return jsonError(e.message, 500);
}

function fail(e: unknown, status = 400): NextResponse {
  return jsonError(e instanceof Error ? e.message : "Lỗi", status);
}

export async function listStudios(s: CtSession, baseId: string | null): Promise<NextResponse> {
  if (baseId) {
    if (!UUID.test(baseId)) return jsonError("base không hợp lệ", 400);
    const { data, error } = await s.supabase
      .from(CT_TABLES.baseStudios)
      .select("sort_order, studio:ct_studios(*)")
      .eq("base_product_id", baseId)
      .order("sort_order")
      .returns<Array<{ sort_order: number; studio: CtStudio | null }>>();
    if (error) return jsonError(error.message, 500);
    return NextResponse.json({ studios: (data ?? []).map((r) => r.studio).filter(Boolean) });
  }
  const { data, error } = await s.supabase.from(CT_TABLES.studios).select("*").order("created_at", { ascending: false }).returns<CtStudio[]>();
  if (error) return jsonError(error.message, 500);
  return NextResponse.json({ studios: data ?? [] });
}

export async function getStudio(s: CtSession, id: string): Promise<NextResponse> {
  const { data: studio, error } = await s.supabase.from(CT_TABLES.studios).select("*").eq("id", id).maybeSingle<CtStudio>();
  if (error) return jsonError(error.message, 500);
  if (!studio) return jsonError("Không tìm thấy studio", 404);
  const [{ data: shots }, { data: links }] = await Promise.all([
    s.supabase.from(CT_TABLES.studioShots).select("*").eq("studio_id", id).order("created_at").returns<CtStudioShot[]>(),
    s.supabase
      .from(CT_TABLES.baseStudios)
      .select("base:ct_base_products(id,name)")
      .eq("studio_id", id)
      .returns<Array<{ base: { id: string; name: string } | null }>>(),
  ]);
  const [{ data: versions }, work] = await Promise.all([
    s.supabase.from(CT_TABLES.studioVersions).select("*").eq("studio_id", id).order("n", { ascending: false }).returns<CtStudioVersion[]>(),
    studioWork(s.supabase, id),
  ]);
  const detail: CtStudioDetail = { studio, shots: shots ?? [], bases: (links ?? []).map((l) => l.base).filter((b): b is { id: string; name: string } => !!b), versions: versions ?? [], work };
  return NextResponse.json(detail);
}

export async function createStudio(s: CtSession, raw: unknown): Promise<NextResponse> {
  try {
    const b = obj(raw);
    const name = text(b.name, 160);
    if (!name) return jsonError("Studio cần tên", 400);
    const kind = (b.kind ?? "room") as CtStudioKind;
    if (!KINDS.includes(kind)) return jsonError("kind phải là room hoặc prop", 400);
    const row = { user_id: s.user.id, name, kind, blend_url: url(b.blend_url) ?? null, glb_url: url(b.glb_url) ?? null, config: normalizeConfig(b.config) };
    const { data, error } = await s.supabase.from(CT_TABLES.studios).insert(row).select("*").single<CtStudio>();
    if (error) return dbError(error);
    return NextResponse.json({ studio: data }, { status: 201 });
  } catch (e) {
    return fail(e);
  }
}

export async function updateStudio(s: CtSession, id: string, raw: unknown): Promise<NextResponse> {
  try {
    const b = obj(raw);
    const patch: Record<string, unknown> = {};
    if (b.name !== undefined) {
      const name = text(b.name, 160);
      if (!name) return jsonError("Studio cần tên", 400);
      patch.name = name;
    }
    if (b.kind !== undefined) {
      if (!KINDS.includes(b.kind as CtStudioKind)) return jsonError("kind phải là room hoặc prop", 400);
      patch.kind = b.kind;
    }
    for (const k of ["blend_url", "glb_url"] as const) {
      const v = url(b[k]);
      if (v !== undefined) patch[k] = v;
    }
    if (b.config !== undefined) patch.config = normalizeConfig(b.config);
    if (!Object.keys(patch).length) return jsonError("Không có gì để sửa", 400);
    const { data, error } = await s.supabase.from(CT_TABLES.studios).update(patch).eq("id", id).select("*").maybeSingle<CtStudio>();
    if (error) return dbError(error);
    if (!data) return jsonError("Không tìm thấy studio", 404);
    return NextResponse.json({ studio: data });
  } catch (e) {
    return fail(e);
  }
}

export async function deleteStudio(s: CtSession, id: string): Promise<NextResponse> {
  const { data, error } = await s.supabase.from(CT_TABLES.studios).delete().eq("id", id).select("id");
  if (error) return jsonError(error.message, 500);
  if (!data?.length) return jsonError("Không tìm thấy studio", 404);
  return new NextResponse(null, { status: 204 });
}

export async function createShot(s: CtSession, studioId: string, raw: unknown): Promise<NextResponse> {
  try {
    const b = obj(raw);
    const name = text(b.name, 160);
    if (!name) return jsonError("Góc máy cần tên", 400);
    const { data: studio } = await s.supabase.from(CT_TABLES.studios).select("id").eq("id", studioId).maybeSingle();
    if (!studio) return jsonError("Không tìm thấy studio", 404);
    const row = { studio_id: studioId, user_id: s.user.id, name, camera: normalizeCamera(b.camera), seed: seedOf(b.seed) };
    const { data, error } = await s.supabase.from(CT_TABLES.studioShots).insert(row).select("*").single<CtStudioShot>();
    if (error) return jsonError(error.message, 500);
    return NextResponse.json({ shot: data }, { status: 201 });
  } catch (e) {
    return fail(e);
  }
}

export async function updateShot(s: CtSession, studioId: string, shotId: string, raw: unknown): Promise<NextResponse> {
  try {
    const b = obj(raw);
    const patch: Record<string, unknown> = {};
    if (b.name !== undefined) {
      const name = text(b.name, 160);
      if (!name) return jsonError("Góc máy cần tên", 400);
      patch.name = name;
    }
    if (b.camera !== undefined) patch.camera = normalizeCamera(b.camera);
    if (b.seed !== undefined) patch.seed = seedOf(b.seed);
    // The shot's GPT relight prompt (every product tried on it uses it); null / "" = back to the system default.
    if (b.relight_prompt !== undefined) patch.relight_prompt = text(b.relight_prompt, 4000) || null;
    if (!Object.keys(patch).length) return jsonError("Không có gì để sửa", 400);
    // A new camera or seed makes the rendered template stale: it is rendered again.
    if (patch.camera || patch.seed !== undefined) Object.assign(patch, { status: "new", template: {}, error: null });
    const { data, error } = await s.supabase.from(CT_TABLES.studioShots).update(patch).eq("id", shotId).eq("studio_id", studioId).select("*").maybeSingle<CtStudioShot>();
    if (error) return jsonError(error.message, 500);
    if (!data) return jsonError("Không tìm thấy góc máy", 404);
    return NextResponse.json({ shot: data });
  } catch (e) {
    return fail(e);
  }
}

export async function deleteShot(s: CtSession, studioId: string, shotId: string): Promise<NextResponse> {
  const { data, error } = await s.supabase.from(CT_TABLES.studioShots).delete().eq("id", shotId).eq("studio_id", studioId).select("id");
  if (error) return jsonError(error.message, 500);
  if (!data?.length) return jsonError("Không tìm thấy góc máy", 404);
  return new NextResponse(null, { status: 204 });
}

/**
 * POST studios/:id/shots/:shot/duplicate (asked 2026-12-15: "clone thẳng góc máy rồi sửa lại tên"): a new shot with
 * the same camera, seed and relight prompt; the camera being the same, the rendered template is reused (status kept).
 */
export async function duplicateShot(s: CtSession, studioId: string, shotId: string, raw: unknown): Promise<NextResponse> {
  const { data: src } = await s.supabase.from(CT_TABLES.studioShots).select("*").eq("id", shotId).eq("studio_id", studioId).maybeSingle<CtStudioShot>();
  if (!src) return jsonError("Không tìm thấy góc máy", 404);
  const name = text(obj(raw).name, 160) || `${src.name.slice(0, 145)} (bản sao)`;
  const ready = src.status === "ready";
  const row = { studio_id: studioId, user_id: s.user.id, name, camera: src.camera, seed: src.seed, relight_prompt: src.relight_prompt ?? null, status: ready ? "ready" : "new", template: ready ? src.template : {} };
  const { data, error } = await s.supabase.from(CT_TABLES.studioShots).insert(row).select("*").single<CtStudioShot>();
  if (error) return jsonError(error.message, 500);
  return NextResponse.json({ shot: data }, { status: 201 });
}

type ShotWithStudio = CtStudioShot & { studio: Pick<CtStudio, "id" | "name" | "kind" | "config"> | null };
const SHOT_COLS = "*, studio:ct_studios(id,name,kind,config)";

/** GET studio-shots — every ready shot, newest studio first (the product page's "Thêm góc khác…"). */
export async function listReadyShots(s: CtSession): Promise<NextResponse> {
  const { data, error } = await s.supabase.from(CT_TABLES.studioShots).select(SHOT_COLS).eq("status", "ready").order("created_at").returns<ShotWithStudio[]>();
  if (error) return jsonError(error.message, 500);
  return NextResponse.json({ shots: data ?? [] });
}

/** GET products/:id/shots — the base's shots (its studios', inherited) and the product's own pinned ones. */
export async function productShots(s: CtSession, productId: string): Promise<NextResponse> {
  const { data: p } = await s.supabase.from(CT_TABLES.products).select("id, base_product_id").eq("id", productId).maybeSingle<{ id: string; base_product_id: string | null }>();
  if (!p) return jsonError("Không tìm thấy sản phẩm", 404);
  let base: ShotWithStudio[] = [];
  if (p.base_product_id) {
    const { data: links } = await s.supabase.from(CT_TABLES.baseStudios).select("studio_id").eq("base_product_id", p.base_product_id).order("sort_order").returns<Array<{ studio_id: string }>>();
    const ids = (links ?? []).map((l) => l.studio_id);
    if (ids.length) {
      const { data } = await s.supabase.from(CT_TABLES.studioShots).select(SHOT_COLS).in("studio_id", ids).order("created_at").returns<ShotWithStudio[]>();
      base = (data ?? []).sort((a, b) => ids.indexOf(a.studio_id) - ids.indexOf(b.studio_id));
    }
  }
  const { data: pins } = await s.supabase.from(CT_TABLES.productShots).select(`sort_order, shot:ct_studio_shots(${SHOT_COLS})`).eq("product_id", productId).order("sort_order").returns<Array<{ shot: ShotWithStudio | null }>>();
  // The base's fabric relight prompt (lib/studio-prompts.ts) — what a shot without its own prompt runs with.
  const { relightPromptFor } = await import("../lib/studio-prompts");
  let baseName: string | null = null;
  if (p.base_product_id) {
    const { data: b } = await s.supabase.from(CT_TABLES.baseProducts).select("name").eq("id", p.base_product_id).maybeSingle<{ name: string }>();
    baseName = b?.name ?? null;
  }
  const fab = relightPromptFor(baseName);
  return NextResponse.json({ base_product_id: p.base_product_id, base, pinned: (pins ?? []).map((r) => r.shot).filter(Boolean), relight_prompt: fab.prompt, fabric: fab.fabric });
}

/** PUT products/:id/shots { shot_ids } — the product's whole pinned list, in order (empty = only the base's). */
export async function setProductShots(s: CtSession, productId: string, raw: unknown): Promise<NextResponse> {
  const ids = obj(raw).shot_ids;
  if (!Array.isArray(ids) || !ids.every((x) => typeof x === "string" && UUID.test(x))) return jsonError("shot_ids cần danh sách id góc máy", 400);
  const unique = [...new Set(ids as string[])].slice(0, 100);
  const { data: p } = await s.supabase.from(CT_TABLES.products).select("id").eq("id", productId).maybeSingle();
  if (!p) return jsonError("Không tìm thấy sản phẩm", 404);
  const del = await s.supabase.from(CT_TABLES.productShots).delete().eq("product_id", productId);
  if (del.error) return jsonError(del.error.message, 500);
  if (unique.length) {
    const ins = await s.supabase.from(CT_TABLES.productShots).insert(unique.map((shot_id, i) => ({ product_id: productId, shot_id, sort_order: i })));
    if (ins.error) return jsonError(ins.error.message, 500);
  }
  return productShots(s, productId);
}

/** PUT base-products/:id/studios — the base's whole list, in order (empty = none). */
export async function setBaseStudios(s: CtSession, baseId: string, raw: unknown): Promise<NextResponse> {
  const ids = obj(raw).studio_ids;
  if (!Array.isArray(ids) || !ids.every((x) => typeof x === "string" && UUID.test(x))) return jsonError("studio_ids cần danh sách id studio", 400);
  const unique = [...new Set(ids as string[])];
  const { data: base } = await s.supabase.from(CT_TABLES.baseProducts).select("id").eq("id", baseId).maybeSingle();
  if (!base) return jsonError("Không tìm thấy product base", 404);
  if (unique.length) {
    const { data: found } = await s.supabase.from(CT_TABLES.studios).select("id").in("id", unique);
    const missing = unique.filter((id) => !(found ?? []).some((r: { id: string }) => r.id === id));
    if (missing.length) return jsonError(`Không có studio: ${missing.join(", ")}`, 400);
  }
  const del = await s.supabase.from(CT_TABLES.baseStudios).delete().eq("base_product_id", baseId);
  if (del.error) return jsonError(del.error.message, 500);
  if (unique.length) {
    const ins = await s.supabase.from(CT_TABLES.baseStudios).insert(unique.map((studio_id, i) => ({ base_product_id: baseId, studio_id, sort_order: i })));
    if (ins.error) return jsonError(ins.error.message, 500);
  }
  return listStudios(s, baseId);
}

/* ------------------------------------------------------------------ Studio 3D page (migration 050, asked 2026-12-15) */

/**
 * Deep-edit contract, applied in order by studio_room.py --edits-json <file> after the room is built (before the cloth
 * simulation when it touches the bed / sofa). `object` = a name from studio.objects; metres / degrees, Blender axes, Z up.
 *   {op:"move", object, to?:[x,y,z], by?:[dx,dy,dz]} · {op:"rotate", object, z_deg} · {op:"scale", object, factor 0.2–5}
 *   {op:"hide", object} · {op:"material", object, color:"#rrggbb", roughness?: 0–1}
 *   {op:"add", asset, name?, at:[x,y,z], z_deg?, scale?}   a prop from studio_room.py's asset library
 * The script prints "EDIT_OK <i>" or "EDIT_SKIP <i> <reason>" per edit.
 */
export const EDIT_OPS = ["move", "rotate", "scale", "hide", "material", "add"] as const;

function num3(v: unknown, what: string): [number, number, number] {
  if (!Array.isArray(v) || v.length !== 3 || !v.every((n) => typeof n === "number" && Number.isFinite(n) && Math.abs(n) < 100)) throw new Error(`${what} cần 3 số [x, y, z] (mét)`);
  return [v[0], v[1], v[2]];
}

export function normalizeEdits(raw: unknown): CtStudioEdit[] {
  if (!Array.isArray(raw)) throw new Error("edits cần một danh sách");
  if (raw.length > 100) throw new Error("Tối đa 100 chỉnh sửa");
  return raw.map((r, i): CtStudioEdit => {
    const e = obj(r);
    const at = `edits[${i}]`;
    const object = text(e.object, 120);
    const need = () => {
      if (!object) throw new Error(`${at}.object: tên vật thể (xem danh sách vật thể của studio)`);
      return object;
    };
    switch (e.op) {
      case "move": {
        if (e.to === undefined && e.by === undefined) throw new Error(`${at}: move cần to hoặc by`);
        return { op: "move", object: need(), ...(e.to !== undefined ? { to: num3(e.to, `${at}.to`) } : {}), ...(e.by !== undefined ? { by: num3(e.by, `${at}.by`) } : {}) };
      }
      case "rotate": {
        const z = Number(e.z_deg);
        if (!Number.isFinite(z) || Math.abs(z) > 360) throw new Error(`${at}.z_deg: số độ −360…360`);
        return { op: "rotate", object: need(), z_deg: z };
      }
      case "scale": {
        const f = Number(e.factor);
        if (!(f >= 0.2 && f <= 5)) throw new Error(`${at}.factor: 0.2–5`);
        return { op: "scale", object: need(), factor: f };
      }
      case "hide":
        return { op: "hide", object: need() };
      case "material": {
        const color = text(e.color, 7);
        if (!/^#[0-9a-f]{6}$/i.test(color)) throw new Error(`${at}.color: dạng #rrggbb`);
        const rough = e.roughness === undefined || e.roughness === null || e.roughness === "" ? undefined : Number(e.roughness);
        if (rough !== undefined && !(rough >= 0 && rough <= 1)) throw new Error(`${at}.roughness: 0–1`);
        return { op: "material", object: need(), color: color.toLowerCase(), ...(rough !== undefined ? { roughness: rough } : {}) };
      }
      case "add": {
        const asset = text(e.asset, 120);
        if (!CT_STUDIO_ASSETS.some((a) => a.value === asset)) throw new Error(`${at}.asset: một trong ${CT_STUDIO_ASSETS.map((a) => a.value).join(", ")}`);
        const name = text(e.name, 120);
        const z = e.z_deg === undefined || e.z_deg === "" ? undefined : Number(e.z_deg);
        const sc = e.scale === undefined || e.scale === "" ? undefined : Number(e.scale);
        if (sc !== undefined && !(sc >= 0.2 && sc <= 5)) throw new Error(`${at}.scale: 0.2–5`);
        return { op: "add", asset, ...(name ? { name } : {}), at: num3(e.at, `${at}.at`), ...(z !== undefined && Number.isFinite(z) ? { z_deg: z } : {}), ...(sc !== undefined ? { scale: sc } : {}) };
      }
      default:
        throw new Error(`${at}.op phải là một trong: ${EDIT_OPS.join(", ")}`);
    }
  });
}

/** PUT studios/:id/edits {edits} — the whole list (empty = none); takes effect at the next build. */
export async function setStudioEdits(s: CtSession, id: string, raw: unknown): Promise<NextResponse> {
  try {
    const edits = normalizeEdits(obj(raw).edits);
    const { data, error } = await s.supabase.from(CT_TABLES.studios).update({ edits }).eq("id", id).select("*").maybeSingle<CtStudio>();
    if (error) return jsonError(error.message, 500);
    if (!data) return jsonError("Không tìm thấy studio", 404);
    return NextResponse.json({ studio: data });
  } catch (e) {
    return fail(e);
  }
}

/** GET studios?full=1 — every studio + shot counts, a thumbnail, its bases, the last scene build. */
export async function listStudioSummaries(s: CtSession): Promise<NextResponse> {
  const [st, sh, ln, jb] = await Promise.all([
    s.supabase.from(CT_TABLES.studios).select("*").order("code", { ascending: false }).returns<CtStudio[]>(),
    s.supabase.from(CT_TABLES.studioShots).select("studio_id, status, template, created_at").order("created_at").returns<Array<{ studio_id: string; status: string; template: Record<string, string> | null }>>(),
    s.supabase.from(CT_TABLES.baseStudios).select("studio_id, base:ct_base_products(id,name)").returns<Array<{ studio_id: string; base: { id: string; name: string } | null }>>(),
    s.supabase.from(CT_TABLES.renderJobs).select("studio_id, status, error, created_at").eq("kind", "scene").order("created_at", { ascending: false }).limit(500).returns<Array<{ studio_id: string; status: string; error: string | null; created_at: string }>>(),
  ]);
  if (st.error) return jsonError(st.error.message, 500);
  const studios: CtStudioSummary[] = (st.data ?? []).map((x) => {
    const shots = (sh.data ?? []).filter((r) => r.studio_id === x.id);
    const job = (jb.data ?? []).find((r) => r.studio_id === x.id);
    return {
      ...x,
      shots: shots.length,
      ready_shots: shots.filter((r) => r.status === "ready").length,
      thumb: shots.find((r) => r.status === "ready" && r.template?.image)?.template?.image ?? null,
      bases: (ln.data ?? []).filter((r) => r.studio_id === x.id && r.base).map((r) => r.base as { id: string; name: string }),
      build: job ? { status: job.status, error: job.error, at: job.created_at } : null,
    };
  });
  return NextResponse.json({ studios });
}

const likeSafe = (t: string) => t.replace(/[%_\\]/g, (c) => `\\${c}`);

/** GET studios/find?q= — "S7" / "7" (its code), its id, its exact name, else the only name containing q. */
export async function findStudio(s: CtSession, q: string): Promise<NextResponse> {
  const t = q.trim();
  if (!t) return jsonError("Cần mã (vd. S7) hoặc tên studio", 400);
  const code = /^s?(\d{1,7})$/i.exec(t);
  let query = s.supabase.from(CT_TABLES.studios).select("id");
  if (code) query = query.eq("code", Number(code[1]));
  else if (UUID.test(t)) query = query.eq("id", t);
  else query = query.ilike("name", likeSafe(t));
  const { data, error } = await query.limit(1).returns<Array<{ id: string }>>();
  if (error) return jsonError(error.message, 500);
  if (data?.[0]) return getStudio(s, data[0].id);
  if (code || UUID.test(t)) return jsonError(`Không có studio ${t}`, 404);
  const like = await s.supabase.from(CT_TABLES.studios).select("id, code, name").ilike("name", `%${likeSafe(t)}%`).limit(10).returns<Array<{ id: string; code: number; name: string }>>();
  const hits = like.data ?? [];
  if (hits.length === 1) return getStudio(s, hits[0].id);
  if (!hits.length) return jsonError(`Không có studio nào tên giống «${t}»`, 404);
  return jsonError(`Nhiều studio khớp «${t}»: ${hits.map((h) => `S${h.code} ${h.name}`).join(" · ")} — nói rõ mã`, 409);
}

/** POST studios/:id/duplicate {name?} — same config + edits + shot cameras; the copy must be built (shots "new"). */
export async function duplicateStudio(s: CtSession, id: string, raw: unknown): Promise<NextResponse> {
  const { data: src } = await s.supabase.from(CT_TABLES.studios).select("*").eq("id", id).maybeSingle<CtStudio>();
  if (!src) return jsonError("Không tìm thấy studio", 404);
  const { blanket: _b, glb_seed: _g, ...config } = src.config ?? {};
  void _b;
  void _g;
  const base = src.name.slice(0, 140);
  let name = text(obj(raw).name, 160) || `${base} (bản sao)`;
  for (let k = 2; k < 50; k++) {
    const { data: clash } = await s.supabase.from(CT_TABLES.studios).select("id").ilike("name", likeSafe(name)).limit(1);
    if (!clash?.length) break;
    name = `${base} (bản sao ${k})`;
  }
  const { data: copy, error } = await s.supabase
    .from(CT_TABLES.studios)
    .insert({ user_id: s.user.id, name, kind: src.kind, config, edits: src.edits ?? [], source: src.source ?? "script", print_object: src.print_object ?? "blanket", print_material: src.print_material ?? "front" })
    .select("*")
    .single<CtStudio>();
  if (error) return dbError(error);
  // A file studio (upload / agent) cannot be rebuilt from parameters: the copy starts from the same files, version 1.
  if ((src.source ?? "script") !== "script" && src.blend_url) {
    const { addVersion } = await import("./studio-versions");
    await addVersion(s.supabase, copy.id, { source: src.source, note: `Nhân bản từ S${src.code} bản ${src.version}`, user_id: s.user.id, blend_url: src.blend_url, glb_url: src.glb_url, files_bytes: src.files_bytes, objects: src.objects, blanket: src.config?.blanket ?? null });
  }
  const { data: shots } = await s.supabase.from(CT_TABLES.studioShots).select("*").eq("studio_id", id).returns<CtStudioShot[]>();
  if (shots?.length)
    await s.supabase.from(CT_TABLES.studioShots).insert(shots.map((x) => ({ studio_id: copy.id, user_id: s.user.id, name: x.name, camera: x.camera, seed: x.seed, relight_prompt: x.relight_prompt ?? null, status: "new", template: {} })));
  return NextResponse.json({ studio: copy }, { status: 201 });
}
