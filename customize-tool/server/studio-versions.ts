/**
 * Studio 3D versions, uploaded .blend files and the studio agent (migration 051, asked 2026-12-15: "Làm nền nạp file +
 * phiên bản trước, rồi agent trên next-pc-02"). Contract with blender_mockup (the agent C:\studio-agent\run.cmd and
 * scripts/studio_tpl.py on next-pc-02): its docs/standard/studio-agent.md. Web API and MCP (studio-tools.ts) share these.
 *
 *   GET    studios/:id/versions               → { versions }   newest first
 *   POST   studios/:id/versions/:n/restore    → { studio }     that version becomes current; shots: its render kept → ready, else "new"
 *   POST   studios/upload                     multipart: file (.blend) | url, studio_id? (new version) | name (new studio),
 *                                             print_object?, print_material?, note? → { studio, job }   queues "import"
 *   POST   studios/design                     { description, model?, name? } → { studio, job }   the agent builds a new studio (any product)
 *   POST   studios/:id/redesign               { description, model? } → { job }   the agent edits the current version (in.blend)
 *
 * Every finished build (scene), import or agent run is a version (addVersion, called from render-jobs.ts workerDone).
 */

import { NextResponse } from "next/server";
import { CT_TABLES } from "../config";
import { CT_STUDIO_AGENT_MODELS, type CtRenderJob, type CtStudio, type CtStudioShot, type CtStudioSource, type CtStudioVersion } from "../types/studio";
import { r2Configured, r2Put, r2PublicUrl } from "./r2";
import type { CtSession } from "./supabase";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OPEN = ["pending", "running"];
const MAX_BLEND = 400 * 1024 * 1024;
const MODELS = CT_STUDIO_AGENT_MODELS.map((m) => m.value) as string[];
const NAME_PART = /^[A-Za-z0-9 _.\-]{1,63}$/;

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a session or service Supabase client
type Db = any;

function jsonError(message: string, status: number): NextResponse {
  return NextResponse.json({ error: message }, { status });
}
function obj(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
}
function text(v: unknown, max: number): string {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}
const likeSafe = (t: string) => t.replace(/[%_\\]/g, (c) => `\\${c}`);

/** A free name: `base`, else `base (2)`, `base (3)` … */
async function freeName(db: Db, base: string): Promise<string> {
  const b = base.slice(0, 140);
  for (let k = 1; k < 60; k++) {
    const name = k === 1 ? b : `${b} (${k})`;
    const { data } = await db.from(CT_TABLES.studios).select("id").ilike("name", likeSafe(name)).limit(1);
    if (!data?.length) return name;
  }
  return `${b} ${Date.now()}`;
}

/** Shots follow the current version: a render made on version n is reused, the others must be rendered again. */
async function shotsFollow(db: Db, studioId: string, n: number): Promise<void> {
  const { data: shots } = await db.from(CT_TABLES.studioShots).select("id, status, renders").eq("studio_id", studioId);
  for (const sh of (shots ?? []) as Array<Pick<CtStudioShot, "id" | "status" | "renders">>) {
    const tpl = sh.renders?.[String(n)];
    const patch = tpl?.image ? { status: "ready", template: tpl, error: null } : { status: "new", template: {}, error: null };
    await db.from(CT_TABLES.studioShots).update(patch).eq("id", sh.id);
  }
}

export type NewVersion = {
  source: CtStudioSource;
  note?: string | null;
  user_id?: string | null;
  blend_url: string | null;
  glb_url: string | null;
  files_bytes?: { blend?: number; glb?: number };
  objects?: unknown[] | null;
  blanket?: unknown;
  meta?: Record<string, unknown>;
};

/** Store a finished build / import / agent run as the studio's next version and make it current. */
export async function addVersion(db: Db, studioId: string, v: NewVersion): Promise<number> {
  const { data: st } = await db.from(CT_TABLES.studios).select("config").eq("id", studioId).maybeSingle();
  const { data: last } = await db.from(CT_TABLES.studioVersions).select("n").eq("studio_id", studioId).order("n", { ascending: false }).limit(1);
  const n = ((last?.[0]?.n as number | undefined) ?? 0) + 1;
  const objects = Array.isArray(v.objects) ? v.objects.slice(0, 300) : [];
  const row = { studio_id: studioId, n, source: v.source, note: v.note ?? null, user_id: v.user_id ?? null, blend_url: v.blend_url, glb_url: v.glb_url, files_bytes: v.files_bytes ?? {}, objects, blanket: v.blanket ?? null, meta: v.meta ?? {} };
  const { error } = await db.from(CT_TABLES.studioVersions).insert(row);
  if (error) throw new Error(error.message);
  const config = { ...((st?.config as Record<string, unknown>) ?? {}), ...(v.blanket ? { blanket: v.blanket } : {}) };
  await db.from(CT_TABLES.studios).update({ version: n, source: v.source, blend_url: v.blend_url, glb_url: v.glb_url, files_bytes: v.files_bytes ?? {}, objects, config }).eq("id", studioId);
  await shotsFollow(db, studioId, n);
  return n;
}

export async function listVersions(s: CtSession, studioId: string): Promise<NextResponse> {
  const { data, error } = await s.supabase.from(CT_TABLES.studioVersions).select("*").eq("studio_id", studioId).order("n", { ascending: false }).returns<CtStudioVersion[]>();
  if (error) return jsonError(error.message, 500);
  return NextResponse.json({ versions: data ?? [] });
}

export async function restoreVersion(s: CtSession, studioId: string, n: number): Promise<NextResponse> {
  const { data: v } = await s.supabase.from(CT_TABLES.studioVersions).select("*").eq("studio_id", studioId).eq("n", n).maybeSingle<CtStudioVersion>();
  if (!v) return jsonError(`Studio không có bản ${n}`, 404);
  const { data: st } = await s.supabase.from(CT_TABLES.studios).select("config").eq("id", studioId).maybeSingle<Pick<CtStudio, "config">>();
  const config = { ...(st?.config ?? {}), ...(v.blanket ? { blanket: v.blanket } : {}) };
  const { data: studio, error } = await s.supabase
    .from(CT_TABLES.studios)
    .update({ version: v.n, source: v.source, blend_url: v.blend_url, glb_url: v.glb_url, files_bytes: v.files_bytes, objects: v.objects, config })
    .eq("id", studioId)
    .select("*")
    .single<CtStudio>();
  if (error) return jsonError(error.message, 500);
  await shotsFollow(s.supabase, studioId, v.n);
  return NextResponse.json({ studio });
}

/** The open / last import or agent job of a studio (the page shows progress + log tail). */
export async function studioWork(db: Db, studioId: string): Promise<CtRenderJob | null> {
  const { data } = await db.from(CT_TABLES.renderJobs).select("*").eq("studio_id", studioId).in("kind", ["import", "design_studio", "scene"]).order("created_at", { ascending: false }).limit(1);
  return (data?.[0] as CtRenderJob | undefined) ?? null;
}

async function openWork(db: Db, studioId: string): Promise<CtRenderJob | null> {
  const { data } = await db.from(CT_TABLES.renderJobs).select("*").eq("studio_id", studioId).in("kind", ["import", "design_studio", "scene"]).in("status", OPEN).limit(1);
  return (data?.[0] as CtRenderJob | undefined) ?? null;
}

/* ------------------------------------------------------------------ upload */

export type UploadInput = { file?: Blob | null; url?: string; studio_id?: string; name?: string; print_object?: string; print_material?: string; note?: string };

/**
 * A .blend made by hand (or anywhere) → a new studio or the next version of one. Kept on R2 under the studio, then the
 * render machine exports the light .glb + the object list (job "import"); done → a version with source "upload".
 */
export async function uploadBlend(s: CtSession, inp: UploadInput): Promise<NextResponse> {
  if (!r2Configured()) return jsonError("R2 chưa cấu hình", 503);
  // A next version keeps the studio's print face unless new names are given (an agent studio's is e.g. «mug», not «blanket»).
  let printObject = text(inp.print_object, 63) || "blanket";
  let printMaterial = text(inp.print_material, 63) || "front";
  if (!NAME_PART.test(printObject) || !NAME_PART.test(printMaterial)) return jsonError("Tên vật thể / vật liệu mặt in chỉ gồm chữ, số, khoảng trắng, . _ -", 400);
  let data: Buffer;
  if (inp.file instanceof Blob) {
    if (inp.file.size > MAX_BLEND) return jsonError("File .blend quá 400 MB", 413);
    data = Buffer.from(await inp.file.arrayBuffer());
  } else if (inp.url && /^https?:\/\//i.test(inp.url)) {
    const res = await fetch(inp.url);
    if (!res.ok) return jsonError(`Không tải được url: HTTP ${res.status}`, 400);
    data = Buffer.from(await res.arrayBuffer());
    if (data.length > MAX_BLEND) return jsonError("File .blend quá 400 MB", 413);
  } else return jsonError("Cần file .blend hoặc url", 400);
  if (data.subarray(0, 7).toString("latin1") !== "BLENDER" && data[0] !== 0x28 && data[0] !== 0x1f) return jsonError("Không phải file .blend (thiếu đầu «BLENDER»)", 400);

  let studio: CtStudio | null = null;
  if (inp.studio_id) {
    if (!UUID.test(inp.studio_id)) return jsonError("studio_id không hợp lệ", 400);
    const { data: st } = await s.supabase.from(CT_TABLES.studios).select("*").eq("id", inp.studio_id).maybeSingle<CtStudio>();
    if (!st) return jsonError("Không tìm thấy studio", 404);
    if (await openWork(s.supabase, st.id)) return jsonError("Studio đang có việc dựng / nạp chưa xong — chờ xong rồi nạp", 409);
    if (!text(inp.print_object, 63) && st.print_object) printObject = st.print_object;
    if (!text(inp.print_material, 63) && st.print_material) printMaterial = st.print_material;
    const { data: up, error } = await s.supabase.from(CT_TABLES.studios).update({ print_object: printObject, print_material: printMaterial }).eq("id", st.id).select("*").single<CtStudio>();
    if (error) return jsonError(error.message, 500);
    studio = up;
  } else {
    const name = text(inp.name, 160);
    if (!name) return jsonError("Studio mới cần tên", 400);
    const { data: st, error } = await s.supabase
      .from(CT_TABLES.studios)
      .insert({ user_id: s.user.id, name: await freeName(s.supabase, name), kind: "room", config: {}, source: "upload", print_object: printObject, print_material: printMaterial })
      .select("*")
      .single<CtStudio>();
    if (error) return jsonError(error.message, 500);
    studio = st;
  }
  const key = `studios/${studio!.id}/uploads/${Date.now()}.blend`;
  await r2Put(key, data, "application/octet-stream");
  const input = { studio: { id: studio!.id, name: studio!.name, print_object: printObject, print_material: printMaterial }, blend_url: r2PublicUrl(key), blend_bytes: data.length, note: text(inp.note, 500) || null, source: "upload" };
  const { data: job, error } = await s.supabase.from(CT_TABLES.renderJobs).insert({ user_id: s.user.id, kind: "import", studio_id: studio!.id, input }).select("*").single<CtRenderJob>();
  if (error) return jsonError(error.message, 500);
  return NextResponse.json({ studio, job }, { status: 201 });
}

/* ------------------------------------------------------------------ the studio agent */

/** The agent gets words + model only: product, size, place and light are in the description (asked 2026-12-16). */
function agentArgs(raw: unknown): { description: string; model: string } | string {
  const b = obj(raw);
  const description = text(b.description, 4000);
  if (description.length < 10) return "Cần mô tả sản phẩm và cảnh muốn dựng (ít nhất vài chữ)";
  const model = text(b.model, 20) || "opus";
  if (!MODELS.includes(model)) return `model phải là một trong: ${MODELS.join(", ")}`;
  return { description, model };
}

/** POST studios/design — the agent builds a new studio from words (one try, ≤ 45 min, no automatic retry). */
export async function designStudio(s: CtSession, raw: unknown): Promise<NextResponse> {
  const a = agentArgs(raw);
  if (typeof a === "string") return jsonError(a, 400);
  const name = await freeName(s.supabase, text(obj(raw).name, 160) || `Agent dựng — ${a.description.replace(/\s+/g, " ").slice(0, 60)}`);
  const { data: studio, error } = await s.supabase
    .from(CT_TABLES.studios)
    .insert({ user_id: s.user.id, name, kind: "room", config: { notes: a.description }, source: "agent" })
    .select("*")
    .single<CtStudio>();
  if (error) return jsonError(error.message, 500);
  const input = { mode: "new", ...a, name, studio: { id: studio.id, name, print_object: studio.print_object, print_material: studio.print_material } };
  const { data: job, error: e2 } = await s.supabase.from(CT_TABLES.renderJobs).insert({ user_id: s.user.id, kind: "design_studio", studio_id: studio.id, input, max_attempts: 1 }).select("*").single<CtRenderJob>();
  if (e2) return jsonError(e2.message, 500);
  return NextResponse.json({ studio, job }, { status: 201 });
}

/** POST studios/:id/redesign — the agent edits the current version (sent as in.blend); done → the next version. */
export async function redesignStudio(s: CtSession, studioId: string, raw: unknown): Promise<NextResponse> {
  const b = obj(raw);
  const { data: studio } = await s.supabase.from(CT_TABLES.studios).select("*").eq("id", studioId).maybeSingle<CtStudio>();
  if (!studio) return jsonError("Không tìm thấy studio", 404);
  if (!studio.blend_url) return jsonError("Studio chưa có file .blend để sửa — dựng hoặc nạp trước", 409);
  if (await openWork(s.supabase, studioId)) return jsonError("Studio đang có việc dựng / nạp chưa xong", 409);
  const a = agentArgs(b);
  if (typeof a === "string") return jsonError(a, 400);
  const input = { mode: "edit", ...a, name: studio.name, in_blend: studio.blend_url, from_version: studio.version, studio: { id: studio.id, name: studio.name, print_object: studio.print_object, print_material: studio.print_material } };
  const { data: job, error } = await s.supabase.from(CT_TABLES.renderJobs).insert({ user_id: s.user.id, kind: "design_studio", studio_id: studioId, input, max_attempts: 1 }).select("*").single<CtRenderJob>();
  if (error) return jsonError(error.message, 500);
  return NextResponse.json({ job }, { status: 201 });
}

/* ------------------------------------------------------------------ worker done (render-jobs.ts) */

type Cam = { name?: unknown; position?: unknown; target?: unknown; lens?: unknown; aspect?: unknown; up?: unknown };

/** import / design_studio finished: the version, and for the agent its shots from result.cameras. */
export async function finishStudioJob(db: Db, job: CtRenderJob, result: Record<string, unknown>): Promise<void> {
  if (!job.studio_id) return;
  const inp = obj(job.input);
  const files = obj(result.files);
  const bytes = (v: unknown) => (typeof v === "number" && v > 0 ? v : undefined);
  const agent = job.kind === "design_studio";
  const n = await addVersion(db, job.studio_id, {
    source: agent ? "agent" : "upload",
    note: agent ? `Agent (${inp.model}) ${inp.mode === "edit" ? "sửa" : "dựng"}: ${String(inp.description ?? "").slice(0, 300)}` : ((inp.note as string | null) ?? "Nạp file .blend"),
    user_id: job.user_id,
    blend_url: (files.blend as string) ?? (inp.blend_url as string) ?? null,
    glb_url: (files.glb as string) ?? null,
    files_bytes: { blend: bytes(result.blend_bytes) ?? bytes(inp.blend_bytes), glb: bytes(result.glb_bytes) },
    objects: Array.isArray(result.objects) ? result.objects : [],
    blanket: result.blanket ?? null,
    meta: agent
      ? { preview: files.preview, log: files.log, summary: text(result.summary, 4000), model: inp.model, model_id: result.model_id ?? null, description: inp.description, mode: inp.mode,
          warnings: Array.isArray(result.warnings) ? result.warnings.slice(0, 20) : [], print_coverage: result.print_coverage ?? null, product: text(result.product, 200) || null, print_size_m: Array.isArray(result.print_size_m) ? result.print_size_m : null, minutes: result.minutes ?? null, turns: result.turns ?? null }
      : {},
  });
  // The agent tells which mesh / material carries the print — the studio follows it.
  if (agent && typeof result.print_object === "string" && result.print_object)
    await db.from(CT_TABLES.studios).update({ print_object: text(result.print_object, 63), print_material: text(result.print_material, 63) || "front" }).eq("id", job.studio_id);
  if (!agent || !Array.isArray(result.cameras)) return;
  const { data: have } = await db.from(CT_TABLES.studioShots).select("name").eq("studio_id", job.studio_id);
  const names = new Set(((have ?? []) as Array<{ name: string }>).map((h) => h.name.toLowerCase()));
  const vec = (v: unknown) => (Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === "number" && Number.isFinite(x)) ? (v as [number, number, number]) : null);
  const rows = (result.cameras as Cam[]).slice(0, 12).flatMap((c, i) => {
    const position = vec(c.position);
    const target = vec(c.target);
    if (!position || !target) return [];
    const name = (text(c.name, 120) || `Góc agent ${i + 1}`) + (names.has(String(c.name ?? "").toLowerCase()) ? ` (bản ${n})` : "");
    const lens = Number(c.lens ?? 35);
    const aspect = Number(c.aspect ?? 0.8);
    const up = vec(c.up);
    return [{ studio_id: job.studio_id, user_id: job.user_id, name, seed: 1, status: "new", template: {}, camera: { position, target, lens: lens >= 8 && lens <= 300 ? lens : 35, aspect: aspect >= 0.25 && aspect <= 4 ? aspect : 0.8, ...(up ? { up } : {}) } }];
  });
  if (rows.length) await db.from(CT_TABLES.studioShots).insert(rows);
}
