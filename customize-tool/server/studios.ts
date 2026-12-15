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
 */

import { NextResponse } from "next/server";
import { CT_TABLES } from "../config";
import type { CtStudio, CtStudioCamera, CtStudioConfig, CtStudioDetail, CtStudioKind, CtStudioShot } from "../types/studio";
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
  return out;
}

function seedOf(v: unknown): number {
  const n = Number(v ?? 0);
  if (!Number.isInteger(n) || n < 0 || n >= 2 ** 31) throw new Error("seed phải là số nguyên ≥ 0");
  return n;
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
  const detail: CtStudioDetail = { studio, shots: shots ?? [], bases: (links ?? []).map((l) => l.base).filter((b): b is { id: string; name: string } => !!b) };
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
    if (error) return jsonError(error.message, 500);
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
    if (error) return jsonError(error.message, 500);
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
