/**
 * Render queue for Studio 3D (migration 046, plan docs/plan/2026-12-14_studio-3d.md step 2). Jobs wait in
 * ct_render_jobs; the render machine (next-pc-02, services/studio-render-worker) PULLS them with its own token, renders
 * in Blender, uploads the files here (it never holds the R2 keys) and reports back. Machine off → jobs simply wait.
 *
 * Editor side (signed-in session; MCP studio-tools.ts calls the same functions):
 *   POST   studios/:id/shots/:shot/render   → { job }   the shot's Blender template (refused while one is queued)
 *   POST   studios/:id/build               → { job }   kind "scene": the studio's .blend + light .glb for the web viewer
 *                                          (from its config; done → blend_url, glb_url, config.blanket set)
 *   GET    render-jobs?shot=&status=        → { jobs }  latest 50
 *   GET    render-jobs/:id                  → { job }
 *   POST   render-jobs/:id/cancel           → { job }   a pending / running job stops (the worker drops it at its next beat)
 *
 * Worker side (Bearer CT_RENDER_WORKER_TOKEN, no session):
 *   POST   render-worker/claim              { worker, kinds?, lease_seconds? } → { job } | 204 (nothing to do)
 *   POST   render-worker/jobs/:id/beat      { worker, lease_seconds?, log? } → { ok, cancelled }
 *   POST   render-worker/jobs/:id/files     multipart: file, name (worker) → { url }   ≤ 200 MB, under the job's folder
 *   POST   render-worker/jobs/:id/done      { worker, result: { files: {name: url}, ... }, log? } → { ok }
 *   POST   render-worker/jobs/:id/fail      { worker, error, log?, retry?, requeue? } → { ok }   retry = back in the queue; requeue = also not counted
 *
 * Kinds import (an uploaded .blend → .glb + objects) and design_studio (the studio agent) end as a studio version —
 * server/studio-versions.ts (migration 051).
 */

import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { CT_TABLES } from "../config";
import type { CtRenderJob, CtRenderJobKind, CtStudio, CtStudioShot } from "../types/studio";
import { r2Configured, r2Put, r2PublicUrl } from "./r2";
import { addVersion, finishStudioJob } from "./studio-versions";
import { ctServiceClient, type CtSession } from "./supabase";

const KINDS: CtRenderJobKind[] = ["template", "apply", "video", "montage", "scene", "import", "design_studio"];
const OPEN = ["pending", "running"];
const MAX_FILE = 200 * 1024 * 1024;
const NAME = /^[a-z0-9][a-z0-9._-]{0,80}$/i;

function jsonError(message: string, status: number): NextResponse {
  return NextResponse.json({ error: message }, { status });
}

function obj(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
}

function clipText(v: unknown, max: number): string | null {
  return typeof v === "string" && v ? v.slice(-max) : null;
}

/* ------------------------------------------------------------------ editor side */

/** Queue the shot's Blender template. An open job for the shot is answered as is (no double render). */
export async function renderShot(s: CtSession, studioId: string, shotId: string): Promise<NextResponse> {
  const { data: shot } = await s.supabase.from(CT_TABLES.studioShots).select("*").eq("id", shotId).eq("studio_id", studioId).maybeSingle<CtStudioShot>();
  if (!shot) return jsonError("Không tìm thấy góc máy", 404);
  const { data: open } = await s.supabase.from(CT_TABLES.renderJobs).select("*").eq("shot_id", shotId).eq("kind", "template").in("status", OPEN).limit(1).maybeSingle<CtRenderJob>();
  if (open) return NextResponse.json({ job: open, queued: false });
  const { data: studio } = await s.supabase.from(CT_TABLES.studios).select("*").eq("id", studioId).maybeSingle<CtStudio>();
  if (!studio) return jsonError("Không tìm thấy studio", 404);
  const input = {
    studio: { id: studio.id, name: studio.name, kind: studio.kind, blend_url: studio.blend_url, config: studio.config, edits: studio.edits ?? [], version: studio.version ?? 0, source: studio.source ?? "script", print_object: studio.print_object ?? "blanket", print_material: studio.print_material ?? "front" },
    shot: { id: shot.id, name: shot.name, camera: shot.camera, seed: shot.seed },
  };
  const { data: job, error } = await s.supabase
    .from(CT_TABLES.renderJobs)
    .insert({ user_id: s.user.id, kind: "template", studio_id: studioId, shot_id: shotId, input })
    .select("*")
    .single<CtRenderJob>();
  if (error) return jsonError(error.message, 500);
  await s.supabase.from(CT_TABLES.studioShots).update({ status: "pending", error: null }).eq("id", shotId);
  return NextResponse.json({ job, queued: true }, { status: 201 });
}

/** Queue the studio's scene build (.blend + .glb). An open one is answered as is. */
export async function buildStudioScene(s: CtSession, studioId: string): Promise<NextResponse> {
  const { data: studio } = await s.supabase.from(CT_TABLES.studios).select("*").eq("id", studioId).maybeSingle<CtStudio>();
  if (!studio) return jsonError("Không tìm thấy studio", 404);
  if ((studio.source ?? "script") !== "script") return jsonError("Studio này từ file nạp / agent dựng — không dựng lại từ tham số được; nạp bản mới hoặc «Sửa bằng mô tả»", 409);
  const { data: open } = await s.supabase.from(CT_TABLES.renderJobs).select("*").eq("studio_id", studioId).eq("kind", "scene").in("status", OPEN).limit(1).maybeSingle<CtRenderJob>();
  if (open) return NextResponse.json({ job: open, queued: false });
  const seed = studio.config.glb_seed ?? studio.config.seeds?.[0] ?? 1;
  const input = { studio: { id: studio.id, name: studio.name, kind: studio.kind, config: studio.config, edits: studio.edits ?? [] }, seed };
  const { data: job, error } = await s.supabase.from(CT_TABLES.renderJobs).insert({ user_id: s.user.id, kind: "scene", studio_id: studioId, input }).select("*").single<CtRenderJob>();
  if (error) return jsonError(error.message, 500);
  return NextResponse.json({ job, queued: true }, { status: 201 });
}

export async function listRenderJobs(s: CtSession, shotId: string | null, status: string | null, productId: string | null = null): Promise<NextResponse> {
  let q = s.supabase.from(CT_TABLES.renderJobs).select("*").order("created_at", { ascending: false }).limit(50);
  if (shotId) q = q.eq("shot_id", shotId);
  // A product's Studio 3D tries (its page): apply jobs carrying its id.
  if (productId) q = q.eq("kind", "apply").eq("input->>product_id", productId);
  if (status) q = q.eq("status", status);
  const { data, error } = await q.returns<CtRenderJob[]>();
  if (error) return jsonError(error.message, 500);
  return NextResponse.json({ jobs: data ?? [] });
}

export async function getRenderJob(s: CtSession, id: string): Promise<NextResponse> {
  const { data, error } = await s.supabase.from(CT_TABLES.renderJobs).select("*").eq("id", id).maybeSingle<CtRenderJob>();
  if (error) return jsonError(error.message, 500);
  return data ? NextResponse.json({ job: data }) : jsonError("Không tìm thấy job", 404);
}

export async function cancelRenderJob(s: CtSession, id: string): Promise<NextResponse> {
  const { data, error } = await s.supabase
    .from(CT_TABLES.renderJobs)
    .update({ status: "cancelled", finished_at: new Date().toISOString(), lease_until: null })
    .eq("id", id)
    .in("status", OPEN)
    .select("*")
    .maybeSingle<CtRenderJob>();
  if (error) return jsonError(error.message, 500);
  if (!data) return jsonError("Job không còn chờ hay đang chạy", 409);
  if (data.shot_id && data.kind === "template") await s.supabase.from(CT_TABLES.studioShots).update({ status: "new" }).eq("id", data.shot_id).in("status", ["pending", "rendering"]);
  return NextResponse.json({ job: data });
}

/* ------------------------------------------------------------------ worker side */

function workerOk(authorization: string | null): boolean {
  const secret = process.env.CT_RENDER_WORKER_TOKEN;
  if (!secret) return false;
  const got = Buffer.from(authorization ?? "");
  const want = Buffer.from(`Bearer ${secret}`);
  return got.length === want.length && timingSafeEqual(got, want);
}

function workerDb() {
  const db = ctServiceClient();
  if (!db) throw new Error("SUPABASE_SERVICE_ROLE_KEY chưa cấu hình");
  return db;
}

type Db = ReturnType<typeof workerDb>;

/** The job when this worker holds it (running, its name), else null. */
async function heldJob(db: Db, id: string, worker: string): Promise<CtRenderJob | null> {
  const { data } = await db.from(CT_TABLES.renderJobs).select("*").eq("id", id).maybeSingle<CtRenderJob>();
  return data && data.status === "running" && data.worker === worker ? data : null;
}

function leaseSeconds(v: unknown): number {
  const n = Math.round(Number(v ?? 600));
  return Number.isFinite(n) ? Math.min(Math.max(n, 60), 3600) : 600;
}

async function workerRoute(authorization: string | null, work: (db: Db) => Promise<NextResponse>): Promise<NextResponse> {
  if (!process.env.CT_RENDER_WORKER_TOKEN) return jsonError("CT_RENDER_WORKER_TOKEN chưa được cấu hình", 503);
  if (!workerOk(authorization)) return jsonError("Unauthorized", 401);
  try {
    return await work(workerDb());
  } catch (e) {
    return jsonError(e instanceof Error ? e.message : "Lỗi", 500);
  }
}

export function workerClaim(authorization: string | null, raw: unknown): Promise<NextResponse> {
  return workerRoute(authorization, async (db) => {
    const b = obj(raw);
    const worker = clipText(b.worker, 80);
    if (!worker) return jsonError("worker cần tên", 400);
    const kinds = Array.isArray(b.kinds) ? (b.kinds.filter((k) => KINDS.includes(k as CtRenderJobKind)) as string[]) : KINDS;
    if (!kinds.length) return jsonError("kinds không hợp lệ", 400);
    const { data, error } = await db.rpc("ct_claim_render_job", { p_worker: worker, p_kinds: kinds, p_lease_seconds: leaseSeconds(b.lease_seconds) });
    if (error) return jsonError(error.message, 500);
    const job = ((data ?? []) as CtRenderJob[])[0];
    if (!job) return new NextResponse(null, { status: 204 });
    if (job.shot_id && job.kind === "template") await db.from(CT_TABLES.studioShots).update({ status: "rendering", error: null }).eq("id", job.shot_id);
    return NextResponse.json({ job });
  });
}

export function workerBeat(authorization: string | null, id: string, raw: unknown): Promise<NextResponse> {
  return workerRoute(authorization, async (db) => {
    const b = obj(raw);
    const worker = clipText(b.worker, 80) ?? "";
    const job = await heldJob(db, id, worker);
    if (!job) return NextResponse.json({ ok: false, cancelled: true });
    const patch: Record<string, unknown> = { lease_until: new Date(Date.now() + leaseSeconds(b.lease_seconds) * 1000).toISOString() };
    const log = clipText(b.log, 20000);
    if (log) patch.log = log;
    await db.from(CT_TABLES.renderJobs).update(patch).eq("id", id);
    return NextResponse.json({ ok: true, cancelled: false });
  });
}

export function workerUpload(authorization: string | null, id: string, form: FormData | null): Promise<NextResponse> {
  return workerRoute(authorization, async (db) => {
    if (!r2Configured()) return jsonError("R2 chưa cấu hình", 503);
    const worker = clipText(form?.get("worker"), 80) ?? "";
    const job = await heldJob(db, id, worker);
    if (!job) return jsonError("Job không do worker này giữ", 409);
    const file = form?.get("file");
    const name = String(form?.get("name") ?? "");
    if (!(file instanceof Blob)) return jsonError("Thiếu file", 400);
    if (!NAME.test(name)) return jsonError("name chỉ gồm chữ, số, . _ -", 400);
    if (file.size > MAX_FILE) return jsonError("File quá 200 MB", 413);
    const folder = job.studio_id ? `studios/${job.studio_id}/${job.shot_id ?? "studio"}/${job.id}` : `render-jobs/${job.id}`;
    const key = `${folder}/${name}`;
    await r2Put(key, Buffer.from(await file.arrayBuffer()), file.type || "application/octet-stream");
    return NextResponse.json({ url: r2PublicUrl(key) });
  });
}

export function workerDone(authorization: string | null, id: string, raw: unknown): Promise<NextResponse> {
  return workerRoute(authorization, async (db) => {
    const b = obj(raw);
    const job = await heldJob(db, id, clipText(b.worker, 80) ?? "");
    if (!job) return jsonError("Job không do worker này giữ", 409);
    const result = obj(b.result);
    const now = new Date().toISOString();
    const { error } = await db.from(CT_TABLES.renderJobs).update({ status: "done", result, log: clipText(b.log, 20000) ?? job.log, finished_at: now, lease_until: null }).eq("id", id);
    if (error) return jsonError(error.message, 500);
    if (job.shot_id && job.kind === "template") {
      const files = obj(result.files);
      // Kept per studio version (migration 051): going back to this version reuses the render.
      const ver = String(obj(obj(job.input).studio).version ?? 0);
      const { data: sh } = await db.from(CT_TABLES.studioShots).select("renders").eq("id", job.shot_id).maybeSingle<{ renders: Record<string, unknown> | null }>();
      await db.from(CT_TABLES.studioShots).update({ status: "ready", template: files, error: null, renders: { ...(sh?.renders ?? {}), [ver]: files } }).eq("id", job.shot_id);
    }
    if (job.kind === "apply") {
      const image = String(obj(result.files).image ?? "");
      // The mockup (+ GPT relight, minutes) is finished in the background: the worker is answered at once.
      if (image) void import("./studio-mockups").then((m) => m.finishApply(db, { ...job, result }, image)).catch((e) => console.error("[ct] studio apply", e));
    }
    if (job.studio_id && job.kind === "scene") {
      const files = obj(result.files);
      const { data: st } = await db.from(CT_TABLES.studios).select("config").eq("id", job.studio_id).maybeSingle<{ config: Record<string, unknown> }>();
      await db.from(CT_TABLES.studios).update({ config: { ...(st?.config ?? {}), glb_seed: Number(obj(job.input).seed ?? 1) } }).eq("id", job.studio_id);
      const bytes = (v: unknown) => (typeof v === "number" && v > 0 ? v : undefined);
      // Migration 051: every build is a version (objects = names an agent can edit, files' sizes).
      await addVersion(db, job.studio_id, {
        source: "script",
        note: "Dựng từ tham số",
        user_id: job.user_id,
        blend_url: (files.blend as string) ?? null,
        glb_url: (files.glb as string) ?? null,
        files_bytes: { blend: bytes(result.blend_bytes), glb: bytes(result.glb_bytes) },
        objects: Array.isArray(result.objects) ? result.objects : [],
        blanket: result.blanket ?? null,
      });
    }
    if (job.kind === "import" || job.kind === "design_studio") await finishStudioJob(db, job, result);
    return NextResponse.json({ ok: true });
  });
}

export function workerFail(authorization: string | null, id: string, raw: unknown): Promise<NextResponse> {
  return workerRoute(authorization, async (db) => {
    const b = obj(raw);
    const job = await heldJob(db, id, clipText(b.worker, 80) ?? "");
    if (!job) return jsonError("Job không do worker này giữ", 409);
    const error = clipText(b.error, 2000) ?? "Lỗi không rõ";
    // requeue: the worker could not start it (the studio agent busy) → pending again, the attempt not counted.
    const requeue = b.requeue === true;
    const retry = requeue || (b.retry === true && job.attempts < job.max_attempts);
    const patch = retry
      ? { status: "pending", error, ...(requeue ? { attempts: Math.max(0, job.attempts - 1) } : {}), log: clipText(b.log, 20000) ?? job.log, worker: null, lease_until: null }
      : { status: "failed", error, log: clipText(b.log, 20000) ?? job.log, finished_at: new Date().toISOString(), lease_until: null };
    const upd = await db.from(CT_TABLES.renderJobs).update(patch).eq("id", id);
    if (upd.error) return jsonError(upd.error.message, 500);
    if (job.shot_id && job.kind === "template") await db.from(CT_TABLES.studioShots).update(retry ? { status: "pending" } : { status: "failed", error }).eq("id", job.shot_id);
    return NextResponse.json({ ok: true, retry, requeue });
  });
}
