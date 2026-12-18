"use client";

/**
 * Product base page → "Studio 3D" (plan docs/plan/2026-12-14_studio-3d.md step 4). The studios the base uses; one
 * opened in a three.js viewer (lib/studio-viewer.ts) to orbit / pan / zoom; "Lưu góc" saves what is on screen as a
 * shot (Blender numbers, lib/studio-camera.ts) and "Dựng khung mẫu" sends it to the render machine. Same API as the
 * MCP studio tools (server/studios.ts, server/render-jobs.ts). A ready shot: "Dán design" lays a product's design on it
 * (+ optional GPT relight, server/studio-mockups.ts) — the pictures become that product's mockups, listed in Mockups.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { Camera, Check, Copy, ImagePlus, Loader2, Pencil, Plus, RefreshCw, RotateCcw, RotateCw, Trash2, X } from "lucide-react";
import type { CtRenderJob, CtStudio, CtStudioDetail, CtStudioShot } from "../../types/studio";
import { studioApi } from "../../lib/studio-api";
import { STUDIO_ASPECTS } from "../../lib/studio-camera";
import type { StudioViewer } from "../../lib/studio-viewer";
import { CtButton, CtInput, CtLightbox, CtSelect } from "../ui";
import { StudioVideoPanel } from "./studio-video-panel";
import { ctConfirm } from "../dialogs";

const STATUS: Record<CtStudioShot["status"], string> = { new: "chưa dựng", pending: "đang chờ máy dựng", rendering: "đang dựng", ready: "sẵn sàng", failed: "hỏng" };

type ProductRef = { id: string; name: string };

export function BaseStudioSection({ baseId, products, onMockup }: { baseId: string; products: ProductRef[]; onMockup: () => void }) {
  const [linked, setLinked] = useState<CtStudio[] | null>(null);
  const [all, setAll] = useState<CtStudio[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      const [mine, every] = await Promise.all([studioApi.list(baseId), studioApi.list()]);
      setLinked(mine);
      setAll(every);
      setOpenId((cur) => cur ?? mine[0]?.id ?? null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [baseId]);
  useEffect(() => void reload(), [reload]);

  const setLinks = async (ids: string[]) => {
    try {
      setLinked(await studioApi.setBaseStudios(baseId, ids));
    } catch (e) {
      setError((e as Error).message);
    }
  };

  if (!linked) return <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />;
  const free = all.filter((s) => !linked.some((l) => l.id === s.id));
  return (
    <div className="space-y-3">
      {error && <p className="text-xs text-red-600 dark:text-red-400">{error}</p>}
      <div className="flex flex-wrap items-center gap-1.5">
        {linked.map((s) => (
          <span key={s.id} className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs ${openId === s.id ? "border-sky-500 bg-sky-500/10" : ""}`}>
            <button type="button" className="min-h-6 font-medium hover:underline" onClick={() => setOpenId(s.id)}>
              {s.name}
            </button>
            <button type="button" aria-label="Bỏ studio khỏi base" title="Bỏ studio khỏi base" className="inline-flex h-6 w-6 items-center justify-center rounded text-muted-foreground hover:text-foreground" onClick={() => void setLinks(linked.filter((x) => x.id !== s.id).map((x) => x.id))}>
              ×
            </button>
          </span>
        ))}
        {free.length > 0 && (
          <CtSelect<string>
            value="__pick"
            onChange={(id) => id !== "__pick" && void setLinks([...linked.map((x) => x.id), id])}
            placeholder="+ Gắn studio có sẵn"
            ariaLabel="Gắn studio có sẵn"
            options={[...free.map((s) => ({ value: s.id, label: s.name }))]}
          />
        )}
        <NewStudio
          onCreated={async (s) => {
            await setLinks([...linked.map((x) => x.id), s.id]);
            setAll((a) => [s, ...a]);
            setOpenId(s.id);
          }}
        />
      </div>
      {linked.length === 0 && <p className="text-xs text-muted-foreground">Base này chưa gắn studio 3D nào.</p>}
      {openId && linked.some((s) => s.id === openId) && <StudioPanel key={openId} studioId={openId} products={products} onMockup={onMockup} />}
    </div>
  );
}

function NewStudio({ onCreated }: { onCreated: (s: CtStudio) => void | Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("Phòng ngủ — giường");
  const [place, setPlace] = useState("bed");
  const [size, setSize] = useState("60x80");
  const [fabric, setFabric] = useState("sherpa");
  const [bedstyle, setBedstyle] = useState("auto");
  const [busy, setBusy] = useState(false);
  if (!open)
    return (
      <CtButton size="sm" onClick={() => setOpen(true)}>
        <Plus className="mr-1 h-3.5 w-3.5" /> Studio mới
      </CtButton>
    );
  return (
    <div className="flex w-full flex-wrap items-center gap-1.5 rounded-md border p-2">
      <CtInput value={name} onChange={(e) => setName(e.target.value)} className="w-48" aria-label="Tên studio" />
      <CtSelect<string> value={place} onChange={setPlace} ariaLabel="Chỗ đặt chăn" options={[{ value: "bed", label: "Trên giường" }, { value: "sofa", label: "Vắt lưng sofa" }, { value: "rack", label: "Trên giá treo" }, { value: "table", label: "Trải trên bàn gỗ" }, { value: "fold", label: "Gập chồng trên ghế băng" }]} />
      {place === "bed" && (
        <CtSelect<string> value={bedstyle} onChange={setBedstyle} ariaLabel="Kiểu trải giường" options={[{ value: "auto", label: "Trải tự nhiên" }, { value: "flat", label: "Trải phẳng" }, { value: "fold", label: "Gập cuối giường" }, { value: "corner", label: "Lật góc" }, { value: "skew", label: "Xéo" }]} />
      )}
      <CtSelect<string> value={size} onChange={setSize} options={["60x80", "50x60", "30x40"].map((v) => ({ value: v, label: `Chăn ${v}` }))} />
      <CtSelect<string> value={fabric} onChange={setFabric} options={[{ value: "sherpa", label: "Sherpa" }, { value: "fleece", label: "Fleece" }]} />
      <CtButton
        size="sm"
        variant="primary"
        disabled={busy || !name.trim()}
        onClick={async () => {
          setBusy(true);
          try {
            const s = await studioApi.create({ name: name.trim(), kind: "room", config: { place, size, fabric, ...(place === "bed" ? { bedstyle } : {}), seeds: [1] } });
            await studioApi.build(s.id);
            await onCreated(s);
            setOpen(false);
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : "Tạo + dựng cảnh"}
      </CtButton>
      <CtButton size="sm" variant="ghost" onClick={() => setOpen(false)}>
        Huỷ
      </CtButton>
    </div>
  );
}

export function StudioPanel({ studioId, products, onMockup }: { studioId: string; products: ProductRef[]; onMockup: () => void }) {
  const [detail, setDetail] = useState<CtStudioDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [aspect, setAspect] = useState(0.8);
  const [lens, setLens] = useState(30);
  const [shotName, setShotName] = useState("");
  const [saving, setSaving] = useState(false);
  const [building, setBuilding] = useState(false);
  // The shot whose name is being edited (also opened right after a shot is saved without a name).
  const [renaming, setRenaming] = useState<string | null>(null);
  // The shot last brought into the viewer (its name was clicked): "Cập nhật góc" writes the view back to it.
  const [current, setCurrent] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  // Pictures open on the page, never in a new tab (rule 2026-12-15).
  const [zoom, setZoom] = useState<number | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<StudioViewer | null>(null);

  const reload = useCallback(async () => {
    try {
      setDetail(await studioApi.get(studioId));
    } catch (e) {
      setError((e as Error).message);
    }
  }, [studioId]);
  useEffect(() => void reload(), [reload]);

  // Poll while a shot or the scene is on the render machine.
  const waiting = !!detail && (detail.shots.some((s) => s.status === "pending" || s.status === "rendering") || (!detail.studio.glb_url && building));
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(() => void reload(), 8000);
    return () => clearInterval(t);
  }, [waiting, reload]);

  const glb = detail?.studio.glb_url ?? null;
  useEffect(() => {
    if (!glb || !canvasRef.current) return;
    let alive = true;
    let viewer: StudioViewer | null = null;
    void import("../../lib/studio-viewer").then(async ({ createStudioViewer }) => {
      if (!alive || !canvasRef.current) return;
      viewer = createStudioViewer(canvasRef.current);
      viewerRef.current = viewer;
      const box = boxRef.current;
      if (box) viewer.resize(box.clientWidth, Math.min(640, window.innerHeight * 0.7));
      const bl = detail?.studio.config.blanket;
      const target: [number, number, number] = bl ? bl.center : [0, 0, 0.6];
      viewer.setCamera({ lens, aspect, target, position: [target[0] + 1.35, target[1] + 3.2, target[2] + 1.0] });
      await viewer.load(glb).then(
        () => alive && setLoaded(true),
        (e: Error) => setError(`Không mở được cảnh 3D: ${e.message}`),
      );
    });
    const onResize = () => boxRef.current && viewerRef.current?.resize(boxRef.current.clientWidth, Math.min(640, window.innerHeight * 0.7));
    window.addEventListener("resize", onResize);
    return () => {
      alive = false;
      window.removeEventListener("resize", onResize);
      viewer?.dispose();
      viewerRef.current = null;
    };
    // The viewer is made once per scene file; lens / aspect follow through the effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [glb]);
  useEffect(() => viewerRef.current?.setCamera({ lens, aspect }), [lens, aspect]);

  if (error) return <p className="text-xs text-red-600 dark:text-red-400">{error}</p>;
  if (!detail) return <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />;
  const { studio, shots } = detail;

  const saveShot = async () => {
    const v = viewerRef.current;
    if (!v) return;
    setSaving(true);
    try {
      const unnamed = !shotName.trim();
      const shot = await studioApi.saveShot(studio.id, { name: shotName.trim() || `Góc ${shots.length + 1}`, camera: v.getCamera(), seed: studio.config.glb_seed ?? 1 });
      setShotName("");
      await reload();
      setCurrent(shot.id);
      // Saved without a name: the cursor goes to the new card's name box.
      if (unnamed) setRenaming(shot.id);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-3">
      {!glb ? (
        <div className="flex items-center gap-2 rounded-md border border-dashed p-4 text-sm">
          <span className="text-muted-foreground">Cảnh 3D của studio này chưa dựng.</span>
          <CtButton
            size="sm"
            disabled={building}
            onClick={async () => {
              setBuilding(true);
              await studioApi.build(studio.id).catch((e: Error) => setError(e.message));
            }}
          >
            {building ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="mr-1 h-3.5 w-3.5" />}
            {building ? "Máy dựng đang làm (1–2 phút)…" : "Dựng cảnh 3D"}
          </CtButton>
        </div>
      ) : (
        <>
          <div ref={boxRef} className="relative flex w-full justify-center rounded-md bg-neutral-200 dark:bg-neutral-800">
            {!loaded && (
              <div className="absolute inset-0 z-10 flex items-center justify-center gap-2 text-sm text-neutral-700 dark:text-neutral-200" data-studio-loading>
                <Loader2 className="h-4 w-4 animate-spin" /> Đang tải cảnh 3D (~9 MB)…
              </div>
            )}
            <canvas ref={canvasRef} data-studio-ready={loaded ? "1" : undefined} className="touch-none" aria-label="Cảnh 3D: kéo để xoay, chuột phải để dời, lăn để phóng" />
          </div>
          <p className="text-xs text-muted-foreground">Chuột trái kéo = xoay quanh · chuột phải kéo = dời · lăn chuột = tới gần / lùi xa. Khung đúng tỉ lệ ảnh sẽ dựng.</p>
          <div className="flex flex-wrap items-center gap-2">
            <CtSelect<string> value={String(aspect)} onChange={(v) => setAspect(Number(v))} options={STUDIO_ASPECTS.map((a) => ({ value: String(a.value), label: a.label }))} />
            <label className="flex items-center gap-1 text-xs">
              Tiêu cự
              <input type="range" min={14} max={85} value={lens} onChange={(e) => setLens(Number(e.target.value))} aria-label="Tiêu cự mm" className="h-6" />
              <span className="w-10 tabular-nums">{lens} mm</span>
            </label>
            <CtInput value={shotName} onChange={(e) => setShotName(e.target.value)} placeholder="Tên góc (vd. Cận chăn trên giường)" className="w-60" />
            <span className="inline-flex items-center gap-0.5">
              <CtButton size="sm" variant="ghost" disabled={!loaded} aria-label="Xoay khung 90° ngược chiều kim đồng hồ" title="Xoay khung 90° ngược chiều kim đồng hồ" onClick={() => viewerRef.current?.rollBy(-90)}>
                <RotateCcw className="h-3.5 w-3.5" />
              </CtButton>
              <CtButton size="sm" variant="ghost" disabled={!loaded} aria-label="Xoay khung 180°" title="Xoay khung 180° (lộn ngược ảnh)" onClick={() => viewerRef.current?.rollBy(180)}>
                180°
              </CtButton>
              <CtButton size="sm" variant="ghost" disabled={!loaded} aria-label="Xoay khung 90° theo chiều kim đồng hồ" title="Xoay khung 90° theo chiều kim đồng hồ" onClick={() => viewerRef.current?.rollBy(90)}>
                <RotateCw className="h-3.5 w-3.5" />
              </CtButton>
            </span>
            <CtButton size="sm" variant="primary" disabled={saving || !loaded} onClick={() => void saveShot()}>
              {saving ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <Camera className="mr-1 h-3.5 w-3.5" />} Lưu góc này
            </CtButton>
          </div>
        </>
      )}

      {glb && shots.length > 0 && <StudioVideoPanel studioId={studio.id} shots={shots} products={products} viewer={() => viewerRef.current} />}

      <CtLightbox images={shots.filter((x) => x.template.image).map((x) => ({ url: x.template.image!, name: x.name }))} index={zoom} onIndex={setZoom} />
      <div className="space-y-1.5">
        <div className="text-xs font-semibold">Góc máy đã lưu ({shots.length})</div>
        {shots.length === 0 && <p className="text-xs text-muted-foreground">Chưa có góc nào.</p>}
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
          {shots.map((s) => (
            <div key={s.id} className="overflow-hidden rounded-md border text-xs">
              {s.template.image ? (
                <button type="button" className="block w-full cursor-zoom-in" title="Xem lớn" onClick={() => setZoom(shots.filter((x) => x.template.image).findIndex((x) => x.id === s.id))}>
                  {/* eslint-disable-next-line @next/next/no-img-element -- our R2 picture */}
                  <img src={s.template.image} alt={s.name} className="aspect-[4/5] w-full bg-neutral-100 object-contain" />
                </button>
              ) : (
                <div className="flex aspect-[4/5] w-full items-center justify-center bg-muted text-foreground">{STATUS[s.status]}</div>
              )}
              <div className="flex items-center gap-1 p-1.5">
                {renaming === s.id ? (
                  <ShotRename
                    name={s.name}
                    onCancel={() => setRenaming(null)}
                    onSave={async (name) => {
                      await studioApi.updateShot(studio.id, s.id, { name }).then(reload, (e: Error) => setError(e.message));
                      setRenaming(null);
                    }}
                  />
                ) : (
                  <>
                    <button
                      type="button"
                      className={`min-h-6 truncate text-left font-medium hover:underline ${current === s.id ? "underline decoration-2 underline-offset-2" : ""}`}
                      title="Đưa cảnh 3D về góc này (rồi xoay lại và bấm Cập nhật góc)"
                      onClick={() => {
                        viewerRef.current?.setCamera(s.camera);
                        setCurrent(s.id);
                      }}
                    >
                      {s.name}
                    </button>
                    <button type="button" aria-label="Đổi tên góc" title="Đổi tên góc" className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground" onClick={() => setRenaming(s.id)}>
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                  </>
                )}
                <span className={`ml-auto shrink-0 ${s.status === "failed" ? "text-red-600 dark:text-red-400" : "text-muted-foreground"}`}>{STATUS[s.status]}</span>
              </div>
              <div className="flex flex-wrap items-center gap-1 px-1.5 pb-1.5">
                {(s.status === "new" || s.status === "failed" || s.status === "ready") && (
                  <CtButton size="sm" onClick={() => void studioApi.renderShot(studio.id, s.id).then(reload, (e: Error) => setError(e.message))}>
                    {s.status === "ready" ? "Dựng lại" : "Dựng khung mẫu"}
                  </CtButton>
                )}
                {current === s.id && loaded && (
                  <CtButton
                    size="sm"
                    title="Ghi đè góc này bằng khung nhìn đang thấy trên cảnh 3D"
                    onClick={async () => {
                      const v = viewerRef.current;
                      if (!v) return;
                      const lose = s.status === "ready" || s.status === "failed";
                      if (lose && !(await ctConfirm({ title: `Cập nhật “${s.name}” theo khung nhìn hiện tại?`, message: "Khung mẫu đã dựng của góc này sẽ bỏ đi, góc về «chưa dựng» — bấm Dựng khung mẫu lại sau.", confirmLabel: "Cập nhật góc" }))) return;
                      await studioApi.updateShot(studio.id, s.id, { camera: { ...v.getCamera(), ...(s.camera.macro ? { macro: true } : {}) } }).then(reload, (e: Error) => setError(e.message));
                    }}
                  >
                    Cập nhật góc
                  </CtButton>
                )}
                <label className="inline-flex min-h-8 items-center gap-1 rounded px-1 text-xs text-foreground/80" title="Góc rất cận: Blender làm hạt nỉ to hơn để thấy rõ chất vải (đổi xong phải dựng lại khung mẫu)">
                  <input
                    type="checkbox"
                    checked={!!s.camera.macro}
                    onChange={(e) => void studioApi.updateShot(studio.id, s.id, { camera: { ...s.camera, macro: e.target.checked } }).then(reload, (er: Error) => setError(er.message))}
                  />
                  Cận chất liệu
                </label>
                <CtButton
                  size="sm"
                  variant="ghost"
                  aria-label="Nhân bản góc"
                  title="Nhân bản góc: cùng camera + prompt, giữ khung mẫu đã dựng — đổi tên rồi lưu prompt riêng"
                  onClick={async () => {
                    try {
                      const copy = await studioApi.duplicateShot(studio.id, s.id);
                      await reload();
                      setRenaming(copy.id);
                    } catch (e) {
                      setError((e as Error).message);
                    }
                  }}
                >
                  <Copy className="h-3.5 w-3.5" />
                </CtButton>
                <CtButton
                  size="sm"
                  variant="ghost"
                  aria-label="Xoá góc"
                  title="Xoá góc"
                  onClick={async () => {
                    if (await ctConfirm({ title: `Xoá góc “${s.name}”?`, confirmLabel: "Xoá", tone: "danger" })) await studioApi.deleteShot(studio.id, s.id).then(reload);
                  }}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </CtButton>
              </div>
              {s.status === "ready" && <ShotMockup studioId={studio.id} shot={s} products={products} onDone={onMockup} />}
              {s.error && <p className="px-1.5 pb-1.5 text-red-600 dark:text-red-400">{s.error}</p>}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/** A ready shot → one product's design on it (+ GPT relight). Polls the job until the mockup(s) are on the product. */
function ShotMockup({ studioId, shot, products, onDone }: { studioId: string; shot: CtStudioShot; products: ProductRef[]; onDone: () => void }) {
  const TEST = "__file";
  const [productId, setProductId] = useState<string>(products[0]?.id ?? TEST);
  const [file, setFile] = useState<string | null>(null);
  const [fileName, setFileName] = useState("");
  const [relight, setRelight] = useState(true);
  const [job, setJob] = useState<CtRenderJob | null>(null);
  const [zoom, setZoom] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const r = (job?.result ?? {}) as { mockup?: string; relight?: string | null; relight_url?: string };
  const finished = !!job && (job.status === "failed" || job.status === "cancelled" || (job.status === "done" && (!!r.mockup || !!r.relight) && r.relight !== "running"));
  useEffect(() => {
    if (!job || finished) return;
    const t = setInterval(async () => {
      const list = await studioApi.jobs(shot.id).catch(() => null);
      const now = list?.find((j) => j.id === job.id);
      if (now) setJob(now);
    }, 6000);
    return () => clearInterval(t);
  }, [job, finished, shot.id]);
  useEffect(() => {
    if (finished && job?.status === "done" && (job.input as { product_id?: string | null }).product_id) onDone();
    // once per finished job
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [finished, job?.id]);

  const busy = !!job && !finished;
  const step = !job ? "" : job.status === "pending" ? "Đang chờ máy dựng…" : job.status === "running" ? "Máy dựng đang dán design…" : r.relight === "running" ? "GPT đang làm lại ánh sáng (1–3 phút)…" : "";
  return (
    <div className="space-y-1.5 border-t px-1.5 py-1.5">
      <CtSelect<string> value={productId} onChange={setProductId} placeholder="Chọn sản phẩm" ariaLabel="Design để dán" options={[...products.map((p) => ({ value: p.id, label: p.name })), { value: TEST, label: "Thử với file design…" }]} />
      {productId === TEST && (
        <label className="flex min-h-6 cursor-pointer flex-col gap-0.5">
          <span className="text-muted-foreground">Ảnh thử không vào Mockups của sản phẩm nào.</span>
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp"
            aria-label="File design để thử"
            className="text-xs file:mr-2 file:rounded file:border file:bg-transparent file:px-2 file:py-1 file:text-xs"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (!f) return;
              setFileName(f.name);
              const r = new FileReader();
              r.onload = () => setFile(String(r.result));
              r.readAsDataURL(f);
            }}
          />
          {fileName && <span className="truncate">{fileName}</span>}
        </label>
      )}
      <label className="flex min-h-6 items-center gap-1.5">
        <input type="checkbox" className="h-4 w-4" checked={relight} onChange={(e) => setRelight(e.target.checked)} />
        AI vẽ lại thành ảnh thật (1 lượt ảnh GPT; bỏ tích = chỉ ảnh Blender để kiểm khung)
      </label>
      <CtButton
        size="sm"
        disabled={busy || !productId || (productId === TEST && !file)}
        onClick={async () => {
          setError(null);
          try {
            setJob(await studioApi.mockup(studioId, shot.id, productId === TEST ? { design_data: file!, relight } : { product_id: productId, relight }));
          } catch (e) {
            setError((e as Error).message);
          }
        }}
      >
        {busy ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <ImagePlus className="mr-1 h-3.5 w-3.5" />} Dán design
      </CtButton>
      {step && <p className="text-muted-foreground">{step}</p>}
      {(r.mockup || r.relight_url) && (
        <div className="grid grid-cols-2 gap-1">
          {[r.mockup, r.relight_url].filter((u): u is string => !!u).map((u, i) => (
            <button key={u} type="button" onClick={() => setZoom(i)} title="Xem lớn" className="cursor-zoom-in">
              {/* eslint-disable-next-line @next/next/no-img-element -- our R2 picture */}
              <img src={u} alt="Mockup studio 3D" className="aspect-[4/5] w-full rounded object-cover" />
            </button>
          ))}
          <CtLightbox images={[r.mockup, r.relight_url].filter((u): u is string => !!u).map((url, i) => ({ url, name: i ? "AI làm lại ánh sáng" : "Blender thô" }))} index={zoom} onIndex={setZoom} />
        </div>
      )}
      {job?.status === "failed" && <p className="text-red-600 dark:text-red-400">{job.error}</p>}
      {r.relight?.startsWith("failed") && <p className="text-red-600 dark:text-red-400">Làm lại ánh sáng hỏng: {r.relight.slice(8)}</p>}
      {error && <p className="text-red-600 dark:text-red-400">{error}</p>}
    </div>
  );
}


function ShotRename({ name, onSave, onCancel }: { name: string; onSave: (name: string) => void | Promise<void>; onCancel: () => void }) {
  const [v, setV] = useState(name);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  const ok = () => (v.trim() && v.trim() !== name ? void onSave(v.trim()) : onCancel());
  return (
    <span className="flex min-w-0 flex-1 items-center gap-0.5">
      <input
        ref={ref}
        value={v}
        onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => (e.key === "Enter" ? ok() : e.key === "Escape" ? onCancel() : undefined)}
        aria-label="Tên góc"
        className="h-7 min-w-0 flex-1 rounded border bg-transparent px-1.5 text-xs"
      />
      <button type="button" aria-label="Lưu tên" title="Lưu tên" className="inline-flex h-6 w-6 items-center justify-center rounded hover:bg-muted" onClick={ok}>
        <Check className="h-3.5 w-3.5" />
      </button>
      <button type="button" aria-label="Huỷ đổi tên" title="Huỷ" className="inline-flex h-6 w-6 items-center justify-center rounded hover:bg-muted" onClick={onCancel}>
        <X className="h-3.5 w-3.5" />
      </button>
    </span>
  );
}
