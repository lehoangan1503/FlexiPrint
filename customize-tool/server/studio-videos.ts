/**
 * Studio 3D videos by words (plan docs/plan/2026-12-14_studio-3d.md step 6). A move — a named kind or a sentence,
 * from a saved shot (+ an end shot) — becomes one camera per frame (lib/studio-moves.ts). The web previews those
 * frames in the three.js viewer; "Quay video" queues a render job kind "video" with the same frames, the render
 * machine films them with EEVEE on the studio's .blend (services/studio-render-worker/video_bl.py) and joins an mp4.
 *
 *   POST studios/:id/moves/plan    { from_shot, to_shot?, kind? | text?, seconds?, fps?, amount?, ease? } → { plan, frames }
 *   POST studios/:id/moves/render  same + { product_id?, resolution? } → { job }   (job.result.files.video = mp4)
 * MCP: plan_camera_move, render_camera_move — the same two functions.
 */

import sharp from "sharp";
import { NextResponse } from "next/server";
import { CT_TABLES } from "../config";
import type { CtProduct } from "../types";
import type { CtRenderJob, CtStudio, CtStudioShot } from "../types/studio";
import { MOVE_KINDS, clampPlan, moveFrames, parseMoveText, type MoveKind, type MovePlan, type MoveCam } from "../lib/studio-moves";
import { isAdmin } from "./ai-styles";
import { fetchImage } from "./char/files";
import { ctUpload } from "./storage";
import type { CtSession } from "./supabase";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OPEN = ["pending", "running"];

function jsonError(message: string, status: number): NextResponse {
  return NextResponse.json({ error: message }, { status });
}

type Planned = { plan: MovePlan; frames: MoveCam[]; from: CtStudioShot; to: CtStudioShot | null; studio: CtStudio; aspect: number };

async function planOf(s: CtSession, studioId: string, raw: unknown): Promise<Planned | NextResponse> {
  const b = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const fromId = String(b.from_shot ?? "");
  const toId = b.to_shot ? String(b.to_shot) : "";
  if (!UUID.test(fromId)) return jsonError("Thiếu from_shot (góc bắt đầu)", 400);
  if (toId && !UUID.test(toId)) return jsonError("to_shot không hợp lệ", 400);
  const { data: studio } = await s.supabase.from(CT_TABLES.studios).select("*").eq("id", studioId).maybeSingle<CtStudio>();
  if (!studio) return jsonError("Không tìm thấy studio", 404);
  const ids = [fromId, ...(toId ? [toId] : [])];
  const { data: shots } = await s.supabase.from(CT_TABLES.studioShots).select("*").eq("studio_id", studioId).in("id", ids).returns<CtStudioShot[]>();
  const from = shots?.find((x) => x.id === fromId);
  const to = toId ? (shots?.find((x) => x.id === toId) ?? null) : null;
  if (!from) return jsonError("Không tìm thấy góc bắt đầu trong studio này", 404);
  if (toId && !to) return jsonError("Không tìm thấy góc kết thúc trong studio này", 404);

  let base: (Partial<MovePlan> & { kind: MoveKind }) | null = null;
  const text = typeof b.text === "string" ? b.text.trim() : "";
  if (text) {
    base = parseMoveText(text, !!to);
    if (!base)
      return jsonError(
        "Chưa hiểu câu lệnh. Dùng một trong các từ: đẩy vào, lùi ra, lia (trái/phải), vòng quanh, nâng cần, hạ cần — kèm số giây, số độ, số mét/cm, % nếu muốn; hoặc chọn góc kết thúc để đi từ góc này sang góc kia.",
        400,
      );
  }
  const kind = (typeof b.kind === "string" && MOVE_KINDS.some((m) => m.kind === b.kind) ? b.kind : base?.kind) as MoveKind | undefined;
  if (!kind) return jsonError(`Thiếu kind hoặc text. kind: ${MOVE_KINDS.map((m) => m.kind).join(", ")}`, 400);
  if (kind === "between" && !to) return jsonError("Kiểu «đi từ góc này sang góc kia» cần to_shot", 400);
  const num = (k: string) => (b[k] === undefined || b[k] === null || b[k] === "" ? undefined : Number(b[k]));
  const plan = clampPlan({
    ...(base ?? {}),
    kind,
    ...(num("seconds") !== undefined ? { seconds: num("seconds") } : {}),
    ...(num("fps") !== undefined ? { fps: num("fps") } : {}),
    ...(num("amount") !== undefined ? { amount: num("amount") } : {}),
    ...(typeof b.ease === "boolean" ? { ease: b.ease } : {}),
  });
  const cam = (x: CtStudioShot): MoveCam => ({ position: x.camera.position, target: x.camera.target, lens: x.camera.lens, ...(x.camera.up ? { up: x.camera.up } : {}) });
  return { plan, frames: moveFrames(plan, cam(from), to ? cam(to) : null), from, to, studio, aspect: from.camera.aspect };
}

/** The frames for the web preview (nothing saved, nothing queued). */
export async function planCameraMove(s: CtSession, studioId: string, raw: unknown): Promise<NextResponse> {
  const p = await planOf(s, studioId, raw);
  if (p instanceof NextResponse) return p;
  const label = MOVE_KINDS.find((m) => m.kind === p.plan.kind)!.label;
  return NextResponse.json({ plan: p.plan, label, aspect: p.aspect, from_shot: p.from.id, to_shot: p.to?.id ?? null, frames: p.frames });
}

/** Queue the move on the render machine. product_id → that product's design on the blanket (else the white blanket). */
export async function renderCameraMove(s: CtSession, studioId: string, raw: unknown): Promise<NextResponse> {
  const p = await planOf(s, studioId, raw);
  if (p instanceof NextResponse) return p;
  if (!p.studio.blend_url) return jsonError("Studio chưa dựng cảnh 3D — bấm Dựng cảnh 3D trước", 409);
  const b = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const { data: open } = await s.supabase.from(CT_TABLES.renderJobs).select("id").eq("studio_id", studioId).eq("kind", "video").in("status", OPEN).limit(1).maybeSingle<{ id: string }>();
  if (open) return jsonError("Studio này đang có một video chờ quay — đợi xong hoặc huỷ nó", 409);
  const resolution = Math.min(1920, Math.max(480, Number(b.resolution) || 960));

  let design: string | null = null;
  let productName: string | null = null;
  const productId = typeof b.product_id === "string" && b.product_id ? b.product_id : "";
  if (productId) {
    if (!UUID.test(productId)) return jsonError("product_id không hợp lệ", 400);
    const { data: product } = await s.supabase.from(CT_TABLES.products).select("*").eq("id", productId).maybeSingle<CtProduct>();
    if (!product || (product.user_id !== s.user.id && !(await isAdmin(s)))) return jsonError("Không có quyền dùng sản phẩm này", 403);
    const { loadArtwork, renderArtwork } = await import("./print-render");
    const { normalizeProductConfig } = await import("../lib/design");
    const bundle = await loadArtwork(s.supabase, productId);
    if (!bundle) return jsonError("Không đọc được thiết kế của sản phẩm", 404);
    let png = await renderArtwork(bundle, normalizeProductConfig(product.config).samples, 2048, "print", { withMain: true });
    png = await sharp(png).flatten({ background: "#ffffff" }).png().toBuffer();
    // The blanket's uv runs mirrored in studio_room.py scenes (step 5, measured): the design is flopped the same way.
    const tplUv = p.from.template?.uv;
    const { uvMirrored } = await import("./studio-mockups");
    const mirrored = tplUv ? await uvMirrored(await fetchImage(tplUv)).catch(() => true) : true;
    if (mirrored) png = await sharp(png).flop().png().toBuffer();
    design = await ctUpload(`studios/${studioId}/videos/designs/${productId}-${Date.now()}.png`, png, "image/png");
    productName = product.name;
  }
  const input = {
    studio: { id: p.studio.id, name: p.studio.name, blend_url: p.studio.blend_url },
    from_shot: p.from.id,
    to_shot: p.to?.id ?? null,
    from_name: p.from.name,
    plan: p.plan,
    aspect: p.aspect,
    resolution,
    engine: "EEVEE",
    samples: 32,
    design,
    product_id: productId || null,
    product_name: productName,
    frames: p.frames,
  };
  const { data: job, error } = await s.supabase.from(CT_TABLES.renderJobs).insert({ user_id: s.user.id, kind: "video", studio_id: studioId, shot_id: p.from.id, input }).select("*").single<CtRenderJob>();
  if (error) return jsonError(error.message, 500);
  return NextResponse.json({ job, frames: p.frames.length }, { status: 201 });
}
