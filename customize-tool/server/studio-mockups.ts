/**
 * Studio 3D mockups (plan docs/plan/2026-12-14_studio-3d.md step 5, asked 2026-12-14): a product's design laid on a
 * saved shot's Blender template by the render machine (job kind "apply", blender_mockup's ap_design_bl.py — no path
 * tracing, the print face keeps the design exactly), then optionally "làm lại ánh sáng GPT" HERE on the Flexi server
 * (chúa thượng 2026-12-14): gpt-image redraws the whole picture as a photo, and the Blender print face is pasted back
 * over it with the photo's broad light carried across (blender_mockup docs/memory/2026-12-13-giu-design.md, way B:
 * detail SSIM 0.93–0.94, ΔE 8–14, no drift). The print face mask is the template's uv map (blue = 1 on the face).
 *
 * Both pictures are added to the product as mockups ("Studio 3D · <shot>", "… · ánh sáng GPT"), beside the AI ones
 * (chúa thượng 2026-12-14: added, not replacing) — so the base page's Mockups list shows them too.
 *
 *   POST studios/:id/shots/:shot/mockup  { product_id | design_data, relight?, trial?, prompt? } → { job }   (MCP studio_mockup)
 *   GET  render-jobs?shot=…|product=…    the jobs; an apply job's result: { files: {image}, mockup, relight, relight_url }
 *   POST render-jobs/:id/relight         { prompt? } GPT again on the same Blender picture (MCP studio_relight_again)
 *   POST render-jobs/:id/repaste         paste the print face again over the kept GPT picture, no GPT (MCP studio_repaste_relight)
 *   POST render-jobs/:id/adopt           { pick: blender | relight } a trial picture → the product's mockups
 *   POST render-jobs/:id/dismiss         a trial hidden from the product page
 *
 * Trial (chúa thượng 15/12: "từ trang sản phẩm phải có nút để thử… sau đó còn đưa vào mockup"): trial: true keeps the
 * pictures on the job only; "Đưa vào mockup" adds the chosen one. The relight prompt: one-off prompt on the job →
 * the shot's relight_prompt (migration 048, every product) → RELIGHT_PROMPT (system default).
 */

import sharp from "sharp";
import { NextResponse } from "next/server";
import { CT_TABLES } from "../config";
import type { CtProduct } from "../types";
import type { CtRenderJob, CtStudioShot } from "../types/studio";
import { CT_IMAGE_MODEL } from "../lib/image-models";
import { isAdmin } from "./ai-styles";
import { fetchImage } from "./char/files";
import { insertAssetAs } from "./handlers";
import { drawImage } from "./pack-images";
import { ctRemove, ctUpload } from "./storage";
import { ctServiceClient, type CtSession } from "./supabase";

const DESIGN_SIDE = 2048;

export { RELIGHT_PROMPT } from "../lib/studio-prompts";
import { RELIGHT_PROMPT } from "../lib/studio-prompts";

function jsonError(message: string, status: number): NextResponse {
  return NextResponse.json({ error: message }, { status });
}

/** Queue a design on a shot: the product's artwork rendered here, uploaded, then the render machine lays it on. */
export async function studioMockup(s: CtSession, studioId: string, shotId: string, raw: unknown): Promise<NextResponse> {
  const b = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const productId = typeof b.product_id === "string" ? b.product_id : "";
  // A loose design file to try (chúa thượng 15/12: "test mockup trên 1 design"): the picture stays on the job only,
  // never in any product's Mockups.
  const file = typeof b.design_data === "string" ? b.design_data : "";
  if (!productId && !file) return jsonError("Cần product_id hoặc design_data (ảnh design data:image/png|jpeg;base64,…)", 400);
  if (productId && !/^[0-9a-f-]{36}$/i.test(productId)) return jsonError("product_id không hợp lệ", 400);
  const relight = b.relight === true;
  const trial = b.trial === true || !productId;
  const oneOff = typeof b.prompt === "string" && b.prompt.trim() ? b.prompt.trim().slice(0, 4000) : null;
  const { data: shot } = await s.supabase.from(CT_TABLES.studioShots).select("*").eq("id", shotId).eq("studio_id", studioId).maybeSingle<CtStudioShot>();
  if (!shot) return jsonError("Không tìm thấy góc máy", 404);
  const t = shot.template;
  if (shot.status !== "ready" || !t.image || !t.light || !t.uv) return jsonError("Góc này chưa có khung mẫu — bấm Dựng khung mẫu trước", 409);
  let design: Buffer;
  let product: CtProduct | null = null;
  if (!productId) {
    const m = /^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\s]+)$/.exec(file);
    if (!m) return jsonError("design_data phải là ảnh PNG/JPEG/WebP dạng data URL", 400);
    const raw = Buffer.from(m[2], "base64");
    if (raw.length > 25 * 1024 * 1024) return jsonError("Ảnh design quá 25 MB", 413);
    try {
      design = await sharp(raw).rotate().resize(DESIGN_SIDE, DESIGN_SIDE, { fit: "inside", withoutEnlargement: true }).flatten({ background: "#ffffff" }).png().toBuffer();
    } catch {
      return jsonError("Không đọc được ảnh design", 400);
    }
  } else {
  const { data: prod } = await s.supabase.from(CT_TABLES.products).select("*").eq("id", productId).maybeSingle<CtProduct>();
  product = prod ?? null;
  if (!product || (product.user_id !== s.user.id && !(await isAdmin(s)))) return jsonError("Không có quyền sửa sản phẩm này", 403);
  if ((product.kind ?? "artwork") !== "product") return jsonError("Đây là artwork — mockup làm trên sản phẩm", 400);

  const { loadArtwork, renderArtwork } = await import("./print-render");
  const bundle = await loadArtwork(s.supabase, productId);
  if (!bundle) return jsonError("Không đọc được thiết kế của sản phẩm", 404);
  const { normalizeProductConfig } = await import("../lib/design");
  const side = Math.min(DESIGN_SIDE, Math.max(bundle.spec?.width ?? 2000, bundle.spec?.height ?? 2000));
  try {
    design = await renderArtwork(bundle, normalizeProductConfig(product.config).samples, side, "print", { withMain: true });
  } catch (e) {
    return jsonError(`Không vẽ được thiết kế: ${e instanceof Error ? e.message : e}`, 500);
  }
  // The print sheet's empty margin stays white on the blanket (the template's face is white).
  design = await sharp(design).flatten({ background: "#ffffff" }).png().toBuffer();
  }
  // A template whose uv runs mirrored (studio_room.py bed, measured 2026-12-14: text came out back to front) gets
  // the design mirrored first, so the print reads the right way round.
  const mirrored = await uvMirrored(await fetchImage(t.uv)).catch(() => false);
  if (mirrored) design = await sharp(design).flop().png().toBuffer();
  const designUrl = await ctUpload(`studios/${studioId}/${shotId}/designs/${productId || "thu"}-${Date.now()}.png`, design, "image/png");
  const input = { template: { image: t.image, light: t.light, uv: t.uv }, design: designUrl, product_id: productId || null, product_name: product?.name ?? null, test: !productId, trial, prompt: oneOff ?? shot.relight_prompt ?? RELIGHT_PROMPT, prompt_level: oneOff ? "temp" : shot.relight_prompt ? "shot" : "system", shot_name: shot.name, mirrored, aspect: shot.camera.aspect, relight };
  const { data: job, error } = await s.supabase.from(CT_TABLES.renderJobs).insert({ user_id: s.user.id, kind: "apply", studio_id: studioId, shot_id: shotId, input }).select("*").single<CtRenderJob>();
  if (error) return jsonError(error.message, 500);
  return NextResponse.json({ job }, { status: 201 });
}

/**
 * Does the template's uv map show the print face mirrored? Seen from the front, u grows to the right and v (Blender,
 * from the bottom) grows UP the picture: du/dx · dv/dy − du/dy · dv/dx < 0 in image rows. Mostly > 0 → mirrored.
 */
export async function uvMirrored(uvPng: Buffer): Promise<boolean> {
  const { data, info } = await sharp(uvPng).resize(240, 240, { fit: "inside", kernel: "nearest" }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const W = info.width;
  const H = info.height;
  const at = (x: number, y: number, c: number) => data[(y * W + x) * 3 + c] / 255;
  let pos = 0;
  let neg = 0;
  for (let y = 1; y < H - 1; y++)
    for (let x = 1; x < W - 1; x++) {
      if (at(x, y, 2) < 0.5 || at(x + 1, y, 2) < 0.5 || at(x, y + 1, 2) < 0.5 || at(x - 1, y, 2) < 0.5 || at(x, y - 1, 2) < 0.5) continue;
      const ux = at(x + 1, y, 0) - at(x - 1, y, 0);
      const uy = at(x, y + 1, 0) - at(x, y - 1, 0);
      const vx = at(x + 1, y, 1) - at(x - 1, y, 1);
      const vy = at(x, y + 1, 1) - at(x, y - 1, 1);
      const det = ux * vy - uy * vx;
      if (det > 0) pos++;
      else if (det < 0) neg++;
    }
  return pos > neg;
}

type Db = NonNullable<ReturnType<typeof ctServiceClient>>;

async function patchResult(db: Db, id: string, patch: Record<string, unknown>): Promise<void> {
  const { data } = await db.from(CT_TABLES.renderJobs).select("result").eq("id", id).maybeSingle<{ result: Record<string, unknown> }>();
  await db.from(CT_TABLES.renderJobs).update({ result: { ...(data?.result ?? {}), ...patch } }).eq("id", id);
}

/**
 * After the worker's "done" of an apply job (render-jobs.ts workerDone, not awaited): the picture → product mockup;
 * relight asked → gpt-image + paste-back → a second mockup. Progress in the job's result (mockup, relight).
 */
export async function finishApply(db: Db, job: CtRenderJob, image: string): Promise<void> {
  const inp = job.input as { product_id?: string; trial?: boolean; prompt?: string; shot_name?: string; aspect?: number; relight?: boolean; template?: { uv?: string } };
  const userId = job.user_id;
  if (!userId) return;
  const name = `Studio 3D · ${inp.shot_name ?? "góc"}`;
  if (!inp.product_id || inp.trial) {
    // A trial (a loose design, or a product's design not yet chosen): the pictures live on the job only.
    try {
      await patchResult(db, job.id, { mockup: image, relight: inp.relight ? "running" : null });
      if (!inp.relight || !inp.template?.uv) return;
      const lit = await relight(await fetchImage(image), await fetchImage(inp.template.uv), inp.aspect ?? 0.8, inp.prompt);
      const url = await ctUpload(`studios/${job.studio_id}/${job.shot_id}/tests/${job.id}-relight.jpg`, lit.picture, "image/jpeg");
      await patchResult(db, job.id, { relight: "done", relight_url: url, relight_raw: lit.rawUrl });
    } catch (e) {
      await patchResult(db, job.id, { relight: inp.relight ? `failed: ${e instanceof Error ? e.message : e}` : null });
    }
    return;
  }
  try {
    const blender = await fetchImage(image);
    const a = await insertAssetAs(db, userId, { productId: inp.product_id, role: "mockup", parentId: null, generationId: null, name, data: blender, meta: {} });
    await patchResult(db, job.id, { mockup: a.url, relight: inp.relight ? "running" : null });
    if (!inp.relight || !inp.template?.uv) return;
    const lit = await relight(blender, await fetchImage(inp.template.uv), inp.aspect ?? 0.8, inp.prompt);
    const b = await insertAssetAs(db, userId, { productId: inp.product_id, role: "mockup", parentId: null, generationId: null, name: `${name} · ánh sáng GPT`, data: lit.picture, meta: {} });
    await patchResult(db, job.id, { relight: "done", relight_url: b.url, relight_raw: lit.rawUrl });
  } catch (e) {
    await patchResult(db, job.id, { relight: inp.relight ? `failed: ${e instanceof Error ? e.message : e}` : null, error: e instanceof Error ? e.message : String(e) });
  }
}

/**
 * gpt-image redraws the Blender picture as a photo; the Blender print face goes back over it (way B): face × the
 * ratio of the two pictures' broad light (Gaussian σ = long side / 120, kept in 0.5–1.2), soft 1 px edge.
 */
export async function relight(blender: Buffer, uvPng: Buffer, aspect: number, prompt = RELIGHT_PROMPT): Promise<{ picture: Buffer; rawUrl: string }> {
  const ratio = `${Math.round(aspect * 1000)}:1000`;
  const dataUrl = `data:image/png;base64,${blender.toString("base64")}`;
  const gpt = await drawImage(CT_IMAGE_MODEL, prompt || RELIGHT_PROMPT, [dataUrl], ratio);
  const rawUrl = await ctUpload(`studios/relight/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.png`, gpt.data, "image/png");
  return { picture: await pasteFace(blender, gpt.data, uvPng), rawUrl };
}

/**
 * The paste-back alone (no GPT): the Blender print face over the GPT picture, carrying the GPT picture's broad light.
 * Used by relight() and by repasteRelight() (pictures made before the 2026-12-18 mask fix, from the kept relight_raw).
 */
export async function pasteFace(blender: Buffer, gptPicture: Buffer, uvPng: Buffer): Promise<Buffer> {
  const meta = await sharp(blender).metadata();
  const W = meta.width ?? 960;
  const H = meta.height ?? 1200;
  const rgb = (buf: Buffer) => sharp(buf).resize(W, H, { fit: "fill", kernel: "lanczos3" }).removeAlpha().toColourspace("srgb").raw().toBuffer();
  const [g, bl] = await Promise.all([rgb(gptPicture), rgb(blender)]);
  const sigma = Math.max(W, H) / 120;
  const blur = (buf: Buffer) => sharp(buf, { raw: { width: W, height: H, channels: 3 } }).blur(sigma).raw().toBuffer();
  const [gg, bb] = await Promise.all([blur(g), blur(bl)]);
  const face = await sharp(uvPng).resize(W, H, { fit: "fill", kernel: "nearest" }).extractChannel(2).raw({ depth: "uchar" }).toBuffer();
  for (let i = 0; i < face.length; i++) face[i] = face[i] > 127 ? 255 : 0;
  // sharp's blur hands a 1-channel raw back as 3 channels (sRGB); reading that as 1 channel interlaces the mask
  // into horizontal stripes over the whole picture (2026-12-18). Take one channel back explicitly.
  const soft = await sharp(face, { raw: { width: W, height: H, channels: 1 } }).blur(1).extractChannel(0).raw({ depth: "uchar" }).toBuffer();
  if (soft.length !== W * H) throw new Error(`print face mask ${soft.length} bytes, expected ${W * H}`);
  const out = Buffer.alloc(W * H * 3);
  for (let p = 0; p < W * H; p++) {
    const m = soft[p] / 255;
    for (let c = 0; c < 3; c++) {
      const i = p * 3 + c;
      const r = Math.min(1.2, Math.max(0.5, (gg[i] + 1) / (bb[i] + 1)));
      out[i] = Math.max(0, Math.min(255, Math.round(g[i] * (1 - m) + bl[i] * r * m)));
    }
  }
  return sharp(out, { raw: { width: W, height: H, channels: 3 } }).jpeg({ quality: 92 }).toBuffer();
}

async function trialJob(s: CtSession, id: string): Promise<{ job: CtRenderJob; product: CtProduct | null } | NextResponse> {
  const { data: job } = await s.supabase.from(CT_TABLES.renderJobs).select("*").eq("id", id).maybeSingle<CtRenderJob>();
  if (!job || job.kind !== "apply") return jsonError("Không tìm thấy lần thử", 404);
  const pid = (job.input as { product_id?: string | null }).product_id;
  if (!pid) return { job, product: null };
  const { data: product } = await s.supabase.from(CT_TABLES.products).select("*").eq("id", pid).maybeSingle<CtProduct>();
  if (!product || (product.user_id !== s.user.id && !(await isAdmin(s)))) return jsonError("Không có quyền sửa sản phẩm này", 403);
  return { job, product };
}

/** POST render-jobs/:id/relight { prompt? } — GPT again on the trial's Blender picture (one gpt-image call). */
export async function relightAgain(s: CtSession, id: string, raw: unknown): Promise<NextResponse> {
  const t = await trialJob(s, id);
  if (t instanceof NextResponse) return t;
  const { job } = t;
  const r = job.result as { mockup?: string; relight?: string | null };
  const inp = job.input as { prompt?: string; aspect?: number; template?: { uv?: string } };
  if (!r.mockup || !inp.template?.uv) return jsonError("Lần thử chưa có ảnh Blender", 409);
  if (r.relight === "running") return jsonError("GPT đang làm ảnh này rồi", 409);
  const b = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const prompt = typeof b.prompt === "string" && b.prompt.trim() ? b.prompt.trim().slice(0, 4000) : inp.prompt || RELIGHT_PROMPT;
  const db = ctServiceClient();
  if (!db) return jsonError("Thiếu service key", 500);
  await db.from(CT_TABLES.renderJobs).update({ input: { ...job.input, relight: true, prompt, prompt_level: prompt === inp.prompt ? (job.input as { prompt_level?: string }).prompt_level ?? "temp" : "temp" } }).eq("id", id);
  await patchResult(db, id, { relight: "running", relight_url: null, adopted_relight: null });
  void (async () => {
    try {
      const lit = await relight(await fetchImage(r.mockup!), await fetchImage(inp.template!.uv!), inp.aspect ?? 0.8, prompt);
      const url = await ctUpload(`studios/${job.studio_id}/${job.shot_id}/tests/${id}-relight-${Date.now()}.jpg`, lit.picture, "image/jpeg");
      await patchResult(db, id, { relight: "done", relight_url: url, relight_raw: lit.rawUrl });
    } catch (e) {
      await patchResult(db, id, { relight: `failed: ${e instanceof Error ? e.message : e}` });
    }
  })();
  return NextResponse.json({ ok: true, prompt }, { status: 202 });
}

/**
 * POST render-jobs/:id/repaste — paste the print face again over the kept GPT picture (result.relight_raw), no GPT call
 * (chúa thượng 18/12/2026: pictures made before the mask fix 71dd5f9 have horizontal stripes). The new picture replaces
 * relight_url; a product mockup made from the old one (a non-trial job's asset, or an adopted trial: meta.trial_src)
 * gets the new file in place — same row, same place in Mockups. A few seconds, answers when done.
 */
export async function repasteRelight(s: CtSession, id: string): Promise<NextResponse> {
  const t = await trialJob(s, id);
  if (t instanceof NextResponse) return t;
  const { job } = t;
  const r = job.result as { mockup?: string; relight?: string | null; relight_url?: string | null; relight_raw?: string | null };
  const inp = job.input as { product_id?: string | null; trial?: boolean; template?: { uv?: string } };
  if (r.relight === "running") return jsonError("GPT đang làm ảnh này rồi", 409);
  if (!r.mockup || !inp.template?.uv) return jsonError("Lần thử chưa có ảnh Blender", 409);
  if (!r.relight_raw) return jsonError("Lần thử không giữ ảnh GPT gốc (relight_raw) — phải Gen AI lại", 409);
  const db = ctServiceClient();
  if (!db) return jsonError("Thiếu service key", 500);
  let picture: Buffer;
  try {
    const [blender, gpt, uv] = await Promise.all([fetchImage(r.mockup), fetchImage(r.relight_raw), fetchImage(inp.template.uv)]);
    picture = await pasteFace(blender, gpt, uv);
  } catch (e) {
    return jsonError(`Dán lại hỏng: ${e instanceof Error ? e.message : e}`, 502);
  }
  const old = r.relight_url ?? null;
  // Product mockups made from the old picture: get the new file in the same row (no duplicate, same order).
  const rows: { id: string; storage_path: string; meta: Record<string, unknown> | null; url: string }[] = [];
  if (old && inp.product_id) {
    const [own, adopted] = await Promise.all([
      db.from(CT_TABLES.assets).select("id, storage_path, meta, url").eq("product_id", inp.product_id).eq("role", "mockup").eq("url", old),
      db.from(CT_TABLES.assets).select("id, storage_path, meta, url").eq("product_id", inp.product_id).eq("role", "mockup").eq("meta->>trial_src", old),
    ]);
    for (const a of [...(own.data ?? []), ...(adopted.data ?? [])]) if (!rows.some((x) => x.id === a.id)) rows.push(a);
  }
  const ownRow = rows.find((a) => a.url === old);
  let url: string;
  if (ownRow) {
    // A non-trial job: relight_url IS the product asset → that asset gets a new file, relight_url follows it.
    const path = ownRow.storage_path.replace(/\.[a-z]+$/i, "") + `-re${Date.now()}.jpg`;
    url = await ctUpload(path, picture, "image/jpeg");
    await db.from(CT_TABLES.assets).update({ url, storage_path: path, mime: "image/jpeg" }).eq("id", ownRow.id);
    await ctRemove([ownRow.storage_path]);
  } else {
    url = await ctUpload(`studios/${job.studio_id}/${job.shot_id}/tests/${id}-repaste-${Date.now()}.jpg`, picture, "image/jpeg");
  }
  for (const a of rows) {
    if (a.id === ownRow?.id) continue;
    const path = a.storage_path.replace(/\.[a-z]+$/i, "") + `-re${Date.now()}.jpg`;
    const u = await ctUpload(path, picture, "image/jpeg");
    await db.from(CT_TABLES.assets).update({ url: u, storage_path: path, mime: "image/jpeg", meta: { ...(a.meta ?? {}), trial_src: url } }).eq("id", a.id);
    await ctRemove([a.storage_path]);
  }
  await patchResult(db, id, { relight: "done", relight_url: url, repasted_at: new Date().toISOString() });
  return NextResponse.json({ ok: true, relight_url: url, old_url: old, mockups_updated: rows.map((a) => a.id) });
}

/** POST render-jobs/:id/adopt { pick } — a trial picture becomes the product's mockup (beside the AI ones). */
export async function adoptTrial(s: CtSession, id: string, raw: unknown): Promise<NextResponse> {
  const t = await trialJob(s, id);
  if (t instanceof NextResponse) return t;
  if (!t.product) return jsonError("Ảnh thử file rời không thuộc sản phẩm nào", 400);
  const b = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const pick = b.pick === "relight" ? "relight" : "blender";
  const r = t.job.result as { mockup?: string; relight_url?: string };
  const src = pick === "relight" ? r.relight_url : r.mockup;
  if (!src) return jsonError(pick === "relight" ? "Chưa có ảnh AI" : "Chưa có ảnh Blender", 409);
  // No stored "adopted" flag: look at the product's real Mockups now — deleted there = can be put in again.
  const { data: have } = await s.supabase.from(CT_TABLES.assets).select("*").eq("product_id", t.product.id).eq("role", "mockup").eq("meta->>trial_src", src).limit(1);
  if (have?.[0]) return NextResponse.json({ asset: have[0], asset_id: have[0].id, already: true });
  const shotName = (t.job.input as { shot_name?: string }).shot_name ?? "góc";
  const name = `Studio 3D · ${shotName}${pick === "relight" ? " · ánh sáng GPT" : ""}`;
  const a = await insertAssetAs(s.supabase, s.user.id, { productId: t.product.id, role: "mockup", parentId: null, generationId: null, name, data: await fetchImage(src), meta: { trial_src: src, trial_job: id } });
  return NextResponse.json({ asset: a }, { status: 201 });
}

/** POST render-jobs/:id/dismiss — the trial no longer shown on the product page. */
export async function dismissTrial(s: CtSession, id: string): Promise<NextResponse> {
  const t = await trialJob(s, id);
  if (t instanceof NextResponse) return t;
  const db = ctServiceClient();
  if (db) await patchResult(db, id, { dismissed: true });
  return NextResponse.json({ ok: true });
}
