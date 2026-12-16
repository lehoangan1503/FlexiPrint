"use client";

/**
 * Studio 3D → "Video" (plan docs/plan/2026-12-14_studio-3d.md step 6): a camera move by words, no keyframes. Pick a
 * start shot (+ an end shot), pick a named move or type a sentence, "Xem thử" plays the move in the 3D viewer above,
 * "Quay video" sends it to the render machine (EEVEE, mp4). Same API as MCP plan_camera_move / render_camera_move.
 */

import { useEffect, useRef, useState } from "react";

/** Seconds per frame for quality «depth» (Cycles + focus + mist) — measured 16/12/2026 on next-pc-02: flat wall 4.4 s/frame, Studio — sofa (truck, f/0.7, fog) 781 s / 96 = 8.1 s → the busier one. */
const DEPTH_SPF = 8;
import { Clapperboard, Loader2, Play, Square } from "lucide-react";
import type { CtRenderJob, CtStudioShot } from "../../types/studio";
import { studioApi } from "../../lib/studio-api";
import { MOVE_KINDS, type MoveCam, type MoveKind } from "../../lib/studio-moves";
import type { StudioViewer } from "../../lib/studio-viewer";
import { CtButton, CtInput, CtSelect } from "../ui";

type ProductRef = { id: string; name: string };

export function StudioVideoPanel({ studioId, shots, products, viewer }: { studioId: string; shots: CtStudioShot[]; products: ProductRef[]; viewer: () => StudioViewer | null }) {
  const [from, setFrom] = useState(shots[0]?.id ?? "");
  const [to, setTo] = useState("");
  const [kind, setKind] = useState<MoveKind | "text">("push_in");
  const [text, setText] = useState("");
  const [seconds, setSeconds] = useState(4);
  const [fps, setFps] = useState(24);
  const [productId, setProductId] = useState("");
  const [quality, setQuality] = useState<"fast" | "depth">("fast");
  const [info, setInfo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [job, setJob] = useState<CtRenderJob | null>(null);
  const stopRef = useRef<(() => void) | null>(null);

  const body = () => ({
    from_shot: from,
    ...(to ? { to_shot: to } : {}),
    // A typed sentence carries its own seconds / fps ("… 3 giây"); the boxes only fill what it leaves out.
    ...(kind === "text" ? { text, ...(/\d\s*(giây|giay|s\b)/i.test(text) ? {} : { seconds }), ...(/\d\s*(fps|hình|hinh)/i.test(text) ? {} : { fps }) } : { kind, seconds, fps }),
  });

  const preview = async () => {
    setError(null);
    try {
      const r = await studioApi.planMove(studioId, body());
      setSeconds(r.plan.seconds);
      setFps(r.plan.fps);
      setInfo(`${r.label} · ${r.plan.seconds} giây · ${r.plan.fps} hình/giây · ${r.frames.length} khung${r.plan.kind === "pan" || r.plan.kind === "orbit" ? ` · ${r.plan.amount}°` : ""}`);
      play(r.frames, r.plan.fps, r.aspect);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const play = (frames: MoveCam[], rate: number, aspect: number) => {
    stopRef.current?.();
    const v = viewer();
    if (!v || !frames.length) return;
    v.setCamera({ aspect });
    let alive = true;
    const t0 = performance.now();
    setPlaying(true);
    const step = () => {
      if (!alive) return;
      const i = Math.min(frames.length - 1, Math.floor(((performance.now() - t0) / 1000) * rate));
      v.setCamera(frames[i]);
      if (i < frames.length - 1) requestAnimationFrame(step);
      else setPlaying(false);
    };
    requestAnimationFrame(step);
    stopRef.current = () => {
      alive = false;
      setPlaying(false);
    };
  };
  useEffect(() => () => stopRef.current?.(), []);

  const done = !!job && ["done", "failed", "cancelled"].includes(job.status);
  useEffect(() => {
    if (!job || done) return;
    const t = setInterval(async () => {
      const now = await studioApi.job(job.id).catch(() => null);
      if (now) setJob(now);
    }, 6000);
    return () => clearInterval(t);
  }, [job, done]);

  const files = (job?.result?.files ?? {}) as { video?: string; poster?: string };
  const frames = Math.max(2, Math.round(seconds * fps));
  const shotOpts = shots.map((s) => ({ value: s.id, label: s.name }));
  if (!shots.length) return <p className="text-xs text-muted-foreground">Lưu ít nhất một góc máy để làm video.</p>;

  return (
    <div className="space-y-2 rounded-md border p-2 text-xs" data-studio-video>
      <div className="font-semibold">Video — quay bằng lệnh chữ</div>
      <div className="flex flex-wrap items-center gap-1.5">
        <span>Từ góc</span>
        <CtSelect<string> value={from} onChange={setFrom} options={shotOpts} ariaLabel="Góc bắt đầu" />
        <span>tới góc</span>
        <CtSelect<string> value={to || "__none"} onChange={(v) => setTo(v === "__none" ? "" : v)} options={[{ value: "__none", label: "(không — quay tại chỗ)" }, ...shotOpts.filter((o) => o.value !== from)]} ariaLabel="Góc kết thúc" />
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <span>Kiểu quay</span>
        <CtSelect<string>
          value={kind}
          onChange={(v) => setKind(v as MoveKind | "text")}
          ariaLabel="Kiểu quay"
          options={[...MOVE_KINDS.filter((m) => !m.needsEnd || to).map((m) => ({ value: m.kind, label: m.label })), { value: "text", label: "Gõ câu lệnh…" }]}
        />
        {kind === "text" && <CtInput value={text} onChange={(e) => setText(e.target.value)} placeholder="vd. vòng quanh chăn 60 độ sang phải, 5 giây" className="w-72" aria-label="Câu lệnh quay" />}
        <label className="flex items-center gap-1">
          Dài
          <input type="number" min={1} max={12} step={0.5} value={seconds} onChange={(e) => setSeconds(Number(e.target.value))} className="h-7 w-14 rounded border bg-transparent px-1" aria-label="Số giây" />
          giây
        </label>
        <CtSelect<string> value={String(fps)} onChange={(v) => setFps(Number(v))} options={[{ value: "24", label: "24 hình/giây" }, { value: "30", label: "30 hình/giây" }]} ariaLabel="Số hình mỗi giây" />
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <CtButton size="sm" disabled={!from || (kind === "text" && !text.trim())} onClick={() => (playing ? stopRef.current?.() : void preview())}>
          {playing ? <Square className="mr-1 h-3.5 w-3.5" /> : <Play className="mr-1 h-3.5 w-3.5" />} {playing ? "Dừng" : "Xem thử trên cảnh 3D"}
        </CtButton>
        <CtSelect<string> value={productId || "__white"} onChange={(v) => setProductId(v === "__white" ? "" : v)} options={[{ value: "__white", label: "Chăn trắng (không design)" }, ...products.map((p) => ({ value: p.id, label: p.name }))]} ariaLabel="Design trên chăn" />
        <CtSelect<string> value={quality} onChange={(v) => setQuality(v as "fast" | "depth")} options={[{ value: "fast", label: "Nhanh (EEVEE)" }, { value: "depth", label: "Chiều sâu (Cycles, chậm)" }]} ariaLabel="Chất lượng video" />
        <CtButton
          size="sm"
          variant="primary"
          disabled={!from || (!!job && !done) || (kind === "text" && !text.trim())}
          onClick={async () => {
            setError(null);
            try {
              setJob(await studioApi.renderMove(studioId, { ...body(), quality, ...(productId ? { product_id: productId } : {}) }));
            } catch (e) {
              setError((e as Error).message);
            }
          }}
        >
          {job && !done ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <Clapperboard className="mr-1 h-3.5 w-3.5" />} Quay video
        </CtButton>
        <span className="text-muted-foreground">{frames} khung · máy dựng khoảng {Math.ceil((frames * (quality === "depth" ? DEPTH_SPF : 1) + 60) / 60)} phút</span>
      </div>
      {info && <p className="text-muted-foreground">{info}</p>}
      {job && !done && <p className="text-muted-foreground">{job.status === "pending" ? "Đang chờ máy dựng…" : "Máy dựng đang quay…"}</p>}
      {job?.status === "failed" && <p className="text-red-600 dark:text-red-400">{job.error}</p>}
      {files.video && (
        <div className="space-y-1">
          <video src={files.video} poster={files.poster} controls loop playsInline className="max-h-[480px] rounded bg-black" />
          <a href={files.video} target="_blank" rel="noreferrer" className="underline">
            Tải video mp4
          </a>
        </div>
      )}
      {error && <p className="text-red-600 dark:text-red-400">{error}</p>}
    </div>
  );
}
