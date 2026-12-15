"use client";

/**
 * "Mockup Studio 3D" on the product page (asked 2026-12-15: "từ trang sản phẩm phải có nút để thử, chọn, vì sau đó còn
 * đưa vào mockup"): the product's design on the ready shots of the studios linked to its base. Tick shots → one button →
 * per shot a try: the raw Blender picture (free, ~35 s) beside the GPT relit one (~75 s, 1 image quota call). Each
 * picture: "Đưa vào mockup" (a real mockup beside the AI ones) — tries stay out of Mockups until then; "Bỏ" hides the try.
 * The relight prompt is editable per try ("Gen lại"), and "Lưu làm prompt của góc này" saves it on the shot (every
 * product uses it). Server: server/studio-mockups.ts (trial, relightAgain, adoptTrial, dismissTrial); MCP studio_mockup
 * {trial: true}, studio_relight_again, adopt_studio_trial.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { Box, Check, ImagePlus, Loader2, RotateCcw, Save, X } from "lucide-react";
import type { CtAsset, CtProduct } from "../../types";
import type { CtRenderJob, CtStudio, CtStudioShot } from "../../types/studio";
import { studioApi } from "../../lib/studio-api";
import { RELIGHT_PROMPT } from "../../lib/studio-prompts";
import { CtButton, CtTextarea, cx } from "../ui";

type Shot = CtStudioShot & { studio: CtStudio };
type Res = { mockup?: string; relight?: string | null; relight_url?: string | null; adopted_blender?: string; adopted_relight?: string; dismissed?: boolean };
type Inp = { trial?: boolean; relight?: boolean; prompt?: string; prompt_level?: string; shot_name?: string };

const LEVEL: Record<string, string> = { system: "prompt mặc định của hệ thống", shot: "prompt riêng của góc này", temp: "prompt sửa riêng cho lần thử này" };

export function StudioTrials({ product, onAssets, flash }: { product: CtProduct; onAssets: (a: CtAsset[]) => void; flash: (m: string) => void }) {
  const baseId = product.base_product_id;
  const [shots, setShots] = useState<Shot[] | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [withAi, setWithAi] = useState(true);
  const [jobs, setJobs] = useState<CtRenderJob[]>([]);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!baseId) return;
    let off = false;
    void (async () => {
      try {
        const studios = await studioApi.list(baseId);
        const all = await Promise.all(studios.map(async (st) => (await studioApi.get(st.id)).shots.filter((s) => s.status === "ready").map((s) => ({ ...s, studio: st }))));
        if (!off) setShots(all.flat());
      } catch (e) {
        if (!off) {
          setShots([]);
          setError((e as Error).message);
        }
      }
    })();
    return () => {
      off = true;
    };
  }, [baseId]);

  const loadJobs = useCallback(async () => {
    const all = await studioApi.productJobs(product.id).catch(() => null);
    if (all) setJobs(all.filter((j) => (j.input as Inp).trial && !(j.result as Res).dismissed));
  }, [product.id]);
  useEffect(() => {
    void loadJobs();
  }, [loadJobs]);
  const open = jobs.some((j) => j.status === "pending" || j.status === "running" || (j.status === "done" && (!(j.result as Res).mockup || (j.result as Res).relight === "running")));
  useEffect(() => {
    if (!open) return;
    const t = setInterval(() => void loadJobs(), 5000);
    return () => clearInterval(t);
  }, [open, loadJobs]);

  const byId = useMemo(() => new Map((shots ?? []).map((s) => [s.id, s])), [shots]);
  const calls = withAi ? picked.length : 0;

  const start = async () => {
    setStarting(true);
    setError(null);
    try {
      for (const id of picked) {
        const s = byId.get(id);
        if (s) await studioApi.mockup(s.studio_id, s.id, { product_id: product.id, relight: withAi, trial: true });
      }
      setPicked([]);
      await loadJobs();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setStarting(false);
    }
  };

  if (!baseId) return null;
  return (
    <section className="rounded-xl border bg-card p-4" data-studio-trials>
      <div className="mb-1 flex items-center gap-2">
        <Box className="h-4 w-4" />
        <h3 className="text-sm font-semibold">Mockup Studio 3D</h3>
      </div>
      <p className="mb-3 text-xs text-muted-foreground">
        Dán design của sản phẩm này lên các góc máy dựng sẵn bằng Blender. Mỗi góc ra 2 ảnh: bản Blender thô (miễn phí, khoảng 35 giây) và bản AI làm lại ánh sáng (khoảng 75 giây, tốn 1 lượt ảnh GPT). Ảnh thử không vào Mockups cho tới khi bấm «Đưa vào mockup».
      </p>
      {shots === null ? (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> Đang tải các góc máy…
        </p>
      ) : shots.length === 0 ? (
        <p className="rounded-md border border-dashed p-3 text-xs">
          Product base của sản phẩm này chưa có góc máy nào sẵn sàng. Vào{" "}
          <a href={`/base-products/${baseId}`} target="_blank" rel="noreferrer" className="font-medium underline">
            trang product base
          </a>{" "}
          → mục Studio 3D: gắn studio, xoay chọn góc, bấm «Lưu góc này» rồi «Dựng khung mẫu».
        </p>
      ) : (
        <>
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
            {shots.map((s) => {
              const on = picked.includes(s.id);
              return (
                <button
                  key={s.id}
                  type="button"
                  aria-pressed={on}
                  onClick={() => setPicked((p) => (on ? p.filter((x) => x !== s.id) : [...p, s.id]))}
                  className={cx("relative overflow-hidden rounded-md border text-left", on ? "border-sky-600 ring-2 ring-sky-600" : "hover:border-foreground/40")}
                  title={`${s.studio.name} · ${s.name}`}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element -- our R2 picture */}
                  <img src={s.template.image} alt={s.name} className="aspect-[4/5] w-full object-cover" />
                  <span className={cx("absolute right-1 top-1 flex h-6 w-6 items-center justify-center rounded border", on ? "border-sky-600 bg-sky-600 text-white" : "border-neutral-400 bg-white/90 text-transparent")}>
                    <Check className="h-4 w-4" />
                  </span>
                  <span className="block truncate px-1.5 py-1 text-xs">{s.name}</span>
                </button>
              );
            })}
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2 text-xs">
            <label className="flex min-h-6 items-center gap-1.5">
              <input type="checkbox" className="h-4 w-4" checked={withAi} onChange={(e) => setWithAi(e.target.checked)} />
              Kèm bản AI làm lại ánh sáng
            </label>
            <span className="text-muted-foreground">{picked.length === 0 ? "Chọn một hay nhiều góc." : calls ? `Sẽ tốn ${calls} lượt ảnh GPT (${picked.length} góc × 1).` : "Không tốn lượt ảnh GPT."}</span>
            <CtButton size="sm" variant="primary" className="ml-auto" disabled={!picked.length || starting} onClick={() => void start()}>
              {starting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ImagePlus className="h-3.5 w-3.5" />} Thử {picked.length || ""} góc
            </CtButton>
          </div>
        </>
      )}
      {error && <p className="mt-2 text-xs text-red-700 dark:text-red-300">{error}</p>}
      {jobs.length > 0 && (
        <div className="mt-3 space-y-3">
          {jobs.map((j) => (
            <Trial key={j.id} job={j} shot={j.shot_id ? byId.get(j.shot_id) : undefined} reload={loadJobs} onAssets={onAssets} flash={flash} />
          ))}
        </div>
      )}
    </section>
  );
}

function Trial({ job, shot, reload, onAssets, flash }: { job: CtRenderJob; shot?: Shot; reload: () => Promise<void>; onAssets: (a: CtAsset[]) => void; flash: (m: string) => void }) {
  const r = job.result as Res;
  const inp = job.input as Inp;
  const used = inp.prompt || RELIGHT_PROMPT;
  const [prompt, setPrompt] = useState(used);
  const [busy, setBusy] = useState("");
  useEffect(() => setPrompt(used), [used]);
  const failed = job.status === "failed" || job.status === "cancelled";
  const blenderWait = !failed && !r.mockup;
  const aiState = r.relight === "running" ? "running" : r.relight?.startsWith("failed") ? "failed" : r.relight_url ? "done" : inp.relight ? (blenderWait ? "waiting" : "running") : "none";

  const act = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    try {
      await fn();
      await reload();
    } catch (e) {
      flash((e as Error).message);
    } finally {
      setBusy("");
    }
  };
  const adopt = (pick: "blender" | "relight") =>
    act(pick, async () => {
      const a = await studioApi.adopt(job.id, pick);
      if (a.asset) onAssets([a.asset]);
      flash("Đã đưa vào Mockups");
    });

  const pic = (label: string, url: string | null | undefined, state: string, pick: "blender" | "relight", adopted?: string) => (
    <figure className="min-w-0">
      <figcaption className="mb-1 text-xs font-medium">{label}</figcaption>
      <div className="flex aspect-[4/5] items-center justify-center overflow-hidden rounded-md border bg-muted text-xs text-foreground">
        {url && state === "done" ? (
          <a href={url} target="_blank" rel="noreferrer" title="Mở ảnh cỡ thật" className="h-full w-full">
            {/* eslint-disable-next-line @next/next/no-img-element -- our R2 picture */}
            <img src={url} alt={label} className="h-full w-full object-cover" />
          </a>
        ) : state === "failed" ? (
          <span className="p-2 text-center text-red-700 dark:text-red-300">Hỏng: {pick === "relight" ? r.relight?.slice(8) : job.error}</span>
        ) : state === "none" ? (
          <span className="p-2 text-center">Chưa làm — bấm «Gen lại» bên dưới (1 lượt)</span>
        ) : (
          <span className="flex flex-col items-center gap-1 p-2 text-center">
            <Loader2 className="h-5 w-5 animate-spin" />
            {state === "waiting" ? "Chờ ảnh Blender…" : pick === "relight" ? "AI đang làm lại ánh sáng (~75 giây)…" : job.status === "pending" ? "Đang chờ máy dựng…" : "Máy dựng đang dán design (~35 giây)…"}
          </span>
        )}
      </div>
      {url && state === "done" && (
        <CtButton size="sm" variant={adopted ? "ghost" : "outline"} className="mt-1 w-full" disabled={!!adopted || busy === pick} onClick={() => void adopt(pick)}>
          {busy === pick ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />} {adopted ? "Đã ở Mockups" : "Đưa vào mockup"}
        </CtButton>
      )}
    </figure>
  );

  return (
    <div className="rounded-lg border p-2">
      <div className="mb-2 flex items-center gap-2 text-xs">
        <span className="min-w-0 flex-1 truncate font-medium">{shot ? `${shot.studio.name} · ${shot.name}` : inp.shot_name ?? "Góc"}</span>
        <span className="shrink-0 text-muted-foreground">{new Date(job.created_at).toLocaleString("vi-VN", { hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit" })}</span>
        <CtButton size="sm" variant="ghost" disabled={busy === "x"} onClick={() => void act("x", () => studioApi.dismiss(job.id))} title="Bỏ lần thử này (ảnh đã đưa vào Mockups vẫn giữ)">
          <X className="h-3.5 w-3.5" /> Bỏ
        </CtButton>
      </div>
      <div className="grid grid-cols-2 gap-2">
        {pic("Blender thô", r.mockup, failed ? "failed" : r.mockup ? "done" : "running", "blender", r.adopted_blender)}
        {pic("AI làm lại ánh sáng", r.relight_url, failed ? "failed" : aiState, "relight", r.adopted_relight)}
      </div>
      <details className="mt-2 text-xs">
        <summary className="flex min-h-6 cursor-pointer items-center">Prompt AI — đang dùng {LEVEL[inp.prompt_level ?? "system"] ?? LEVEL.system}</summary>
        <CtTextarea value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={5} className="mt-1 text-xs" aria-label="Prompt AI làm lại ánh sáng" />
        <div className="mt-1 flex flex-wrap gap-1.5">
          <CtButton size="sm" variant="outline" disabled={!r.mockup || r.relight === "running" || busy === "re" || !prompt.trim()} onClick={() => void act("re", () => studioApi.relightAgain(job.id, prompt))} title="Làm lại ảnh AI của góc này với prompt trong ô — tốn 1 lượt ảnh GPT">
            {busy === "re" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RotateCcw className="h-3.5 w-3.5" />} Gen lại (1 lượt)
          </CtButton>
          {shot && (
            <CtButton
              size="sm"
              variant="outline"
              disabled={busy === "save" || !prompt.trim()}
              onClick={() =>
                void act("save", async () => {
                  await studioApi.setShotPrompt(shot.studio_id, shot.id, prompt.trim() === RELIGHT_PROMPT ? "" : prompt);
                  flash(`Đã lưu prompt cho góc «${shot.name}» — mọi sản phẩm thử góc này sẽ dùng`);
                })
              }
              title="Mọi sản phẩm thử trên góc này sẽ dùng prompt trong ô"
            >
              {busy === "save" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />} Lưu làm prompt của góc này
            </CtButton>
          )}
          {prompt !== RELIGHT_PROMPT && (
            <CtButton size="sm" variant="ghost" onClick={() => setPrompt(RELIGHT_PROMPT)}>
              Về prompt mặc định
            </CtButton>
          )}
        </div>
      </details>
    </div>
  );
}
