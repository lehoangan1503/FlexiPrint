"use client";

/**
 * "Mockup Studio 3D" on the product page: the product's design on the ready shots of the studios linked to its base.
 * Laid out as numbered steps (asked 2026-12-15: "giao diện rối, khối chưa tách"): 1 Chọn cách (ai-mockups.tsx) ·
 * 2 Chọn góc (a grid; a tried shot gets a green ring + «Đã thử · n» and its newest trial as thumbnail; nothing is stored about Mockups — «Đưa vào mockup» always works, the server checks the real Mockups, asked 2026-12-15
 * — its trials sit right under the grid IN the same block, a click on the badge scrolls there — asked 2026-12-15) · 3 Prompt AI (mix only). Each step is its own card. Shots: tick many (click the whole card),
 * "Chọn tất cả/Bỏ chọn", one accent run button. Tries: prompt + «Gen AI» always shown, tick many → sticky bulk bar
 * (Gen AI N lượt · Đưa N ảnh vào mockup · Bỏ). Every picture opens in CtLightbox on the page — NEVER a new tab
 * (rule 2026-12-15). The mix prompt = shot prompt (or the system RELIGHT_PROMPT) + an optional scene note, which can
 * be filled from the product's AI mockup prompts (the "Từ prompt" tab). Server: server/studio-mockups.ts; MCP
 * studio_mockup {trial, prompt}, studio_relight_again, adopt_studio_trial.
 */

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Check, Copy, ImagePlus, Loader2, Maximize2, Plus, RotateCcw, Save, Sparkles, X } from "lucide-react";
import type { CtAsset, CtProduct } from "../../types";
import type { CtRenderJob } from "../../types/studio";
import { studioApi, type ProductShots, type ShotWithStudio } from "../../lib/studio-api";
import { RELIGHT_PROMPT, isSystemRelightPrompt } from "../../lib/studio-prompts";
import { CtButton, CtLightbox, CtTextarea, cx } from "../ui";

type Shot = ShotWithStudio;
type Res = { mockup?: string; relight?: string | null; relight_url?: string | null; relight_raw?: string | null; repasted_at?: string; adopted_blender?: string; adopted_relight?: string; dismissed?: boolean };
type Inp = { trial?: boolean; relight?: boolean; prompt?: string; prompt_level?: string; shot_name?: string };

const LEVEL: Record<string, string> = { system: "prompt mặc định của hệ thống", shot: "prompt riêng của góc", temp: "prompt sửa riêng cho lần thử này" };

export type MockupWay = "ai" | "3d" | "mix";

/** One numbered step: its own card, clearly apart from the page and from the next step. */
export function Step({ n, title, hint, children, className }: { n: number; title: string; hint?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cx("rounded-xl border border-border bg-card p-4 shadow-sm", className)} aria-label={title}>
      <header className="mb-3 flex flex-wrap items-center gap-2">
        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-sky-600 text-xs font-bold text-white dark:bg-sky-500 dark:text-sky-950">{n}</span>
        <h3 className="text-sm font-semibold">{title}</h3>
        {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
      </header>
      {children}
    </section>
  );
}

/** Sticky action bar at the bottom of a step. */
const GRID = "grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-5";

function Bar({ children }: { children: ReactNode }) {
  return <div className="sticky bottom-2 z-10 mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-sky-600/40 bg-background/95 px-3 py-2 text-xs shadow-md backdrop-blur">{children}</div>;
}

const withScene = (prompt: string, scene: string) => (scene.trim() ? `${prompt.trim()}\n\nScene context (keep the printed design exactly as it is): ${scene.trim()}` : prompt);

/**
 * Steps 2–4 of the mockup block. way "mix" (and the old "3d") = Blender frame + GPT redraw — every Studio 3D picture is
 * AI-drawn since 18/12/2026; "ai" = only the tries list.
 * `scenes` = the product's AI mockup prompts (tab «Từ prompt») — offered as scene notes for the relight prompt.
 */
export function StudioTrials({ product, way, scenes = [], onAssets, flash }: { product: CtProduct; way: MockupWay; scenes?: string[]; onAssets: (a: CtAsset[]) => void; flash: (m: string) => void }) {
  const [sets, setSets] = useState<ProductShots | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [jobs, setJobs] = useState<CtRenderJob[]>([]);
  // The shot whose trials were just jumped to (badge click): its trial cards glow a moment.
  const [glow, setGlow] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  /** null = not edited: each shot runs its own saved prompt (or the system one). */
  const [prompt, setPrompt] = useState<string | null>(null);
  const [scene, setScene] = useState("");
  const [tick, setTick] = useState<string[]>([]);
  const [bulk, setBulk] = useState("");
  const [zoom, setZoom] = useState<{ images: Array<{ url: string; name: string }>; i: number } | null>(null);
  const withAi = way !== "ai";
  /** The base's fabric prompt (fleece / sherpa / woven, lib/studio-prompts.ts), else the general one. */
  const basePrompt = sets?.relight_prompt ?? RELIGHT_PROMPT;

  const loadShots = useCallback(async () => {
    try {
      setSets(await studioApi.productShots(product.id));
    } catch (e) {
      setSets({ base_product_id: product.base_product_id ?? null, base: [], pinned: [] });
      setError((e as Error).message);
    }
  }, [product.id, product.base_product_id]);
  useEffect(() => {
    void loadShots();
  }, [loadShots]);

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

  const pinnedIds = useMemo(() => (sets?.pinned ?? []).map((s) => s.id), [sets]);
  const baseReady = useMemo(() => (sets?.base ?? []).filter((s) => s.status === "ready" && !pinnedIds.includes(s.id)), [sets, pinnedIds]);
  const pinned = useMemo(() => sets?.pinned ?? [], [sets]);
  const all = useMemo(() => [...baseReady, ...pinned.filter((s) => s.status === "ready")], [baseReady, pinned]);
  const byId = useMemo(() => new Map([...(sets?.base ?? []), ...pinned].map((s) => [s.id, s])), [sets, pinned]);
  const ownPrompt = picked.filter((id) => byId.get(id)?.relight_prompt).length;

  const pin = async (ids: string[]) => {
    try {
      setSets(await studioApi.setProductShots(product.id, ids));
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const duplicate = async (s: ShotWithStudio) => {
    try {
      const copy = await studioApi.duplicateShot(s.studio_id, s.id);
      await pin([...pinnedIds, copy.id]);
      setRenaming(copy.id);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  /** The prompt a shot runs with in "mix": the edited one, else its own, else the system one — plus the scene note. */
  const promptFor = (s: ShotWithStudio) => withScene(prompt ?? s.relight_prompt ?? basePrompt, scene);
  const start = async () => {
    setStarting(true);
    setError(null);
    try {
      for (const id of picked) {
        const s = byId.get(id);
        if (!s) continue;
        const custom = withAi && (prompt !== null || scene.trim()) ? promptFor(s) : undefined;
        await studioApi.mockup(s.studio_id, s.id, { product_id: product.id, relight: withAi, trial: true, ...(custom ? { prompt: custom } : {}) });
      }
      setPicked([]);
      await loadJobs();
      flash(`Đã gửi ${picked.length} góc — kết quả hiện ngay bên phải từng góc`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setStarting(false);
    }
  };

  const pictures = useMemo(() => {
    const out: Array<{ url: string; name: string }> = [];
    for (const j of jobs) {
      const r = j.result as Res;
      const n = (j.input as Inp).shot_name ?? "Góc";
      if (r.mockup) out.push({ url: r.mockup, name: `${n} · Blender thô` });
      if (r.relight_url) out.push({ url: r.relight_url, name: `${n} · AI làm lại ánh sáng` });
    }
    return out;
  }, [jobs]);
  const zoomTrial = (url: string) => setZoom({ images: pictures, i: Math.max(0, pictures.findIndex((p) => p.url === url)) });
  const zoomShot = (s: ShotWithStudio) => {
    const imgs = all.filter((x) => x.template.image).map((x) => ({ url: x.template.image!, name: `${x.studio?.name ?? ""} · ${x.name}` }));
    setZoom({ images: imgs, i: Math.max(0, imgs.findIndex((p) => p.url === s.template.image)) });
  };

  const ticked = jobs.filter((j) => tick.includes(j.id));
  const runBulk = async (key: string, fn: (j: CtRenderJob) => Promise<unknown>, done: string) => {
    setBulk(key);
    try {
      for (const j of ticked) await fn(j);
      flash(done);
      setTick([]);
      await loadJobs();
    } catch (e) {
      flash((e as Error).message);
    } finally {
      setBulk("");
    }
  };
  const canGen = ticked.filter((j) => (j.result as Res).mockup && (j.result as Res).relight !== "running");
  const canPaste = ticked.filter((j) => (j.result as Res).relight_raw && (j.result as Res).relight_url && (j.result as Res).relight !== "running");
  const canAdopt = ticked.filter((j) => {
    const r = j.result as Res;
    return !!(r.relight_url || r.mockup);
  });

  const card = (s: ShotWithStudio, own: boolean) => {
    const on = picked.includes(s.id);
    const mine = jobs.filter((j) => j.shot_id === s.id);
    const lastPic = [...mine].sort((a, b) => b.created_at.localeCompare(a.created_at)).map((j) => (j.result as Res).relight_url || (j.result as Res).mockup).find(Boolean);
    const toggle = () => setPicked((p) => (on ? p.filter((x) => x !== s.id) : [...p, s.id]));
    return (
      <div key={s.id} className={cx("relative overflow-hidden rounded-lg border-2 bg-background transition", on ? "border-sky-600 shadow-md dark:border-sky-400" : "border-transparent hover:ring-foreground/40", mine.length ? "ring-2 ring-emerald-500" : "ring-1 ring-border")}>
        <button type="button" aria-pressed={on} onClick={toggle} className="relative block w-full text-left" title={`${on ? "Bỏ chọn" : "Chọn"} «${s.name}»`}>
          {/* eslint-disable-next-line @next/next/no-img-element -- our R2 picture */}
          <img src={lastPic ?? s.template.image} alt={s.name} className="aspect-[4/5] w-full object-cover" />
          <span className={cx("absolute left-1.5 top-1.5 flex h-6 w-6 items-center justify-center rounded-full border-2 shadow", on ? "border-sky-600 bg-sky-600 text-white" : "border-white bg-black/30 text-transparent")}>
            <Check className="h-4 w-4" />
          </span>
        </button>
        {mine.length > 0 && (
          <button
            type="button"
            onClick={() => goTrials(s.id)}
            title="Tới ảnh thử của góc này"
            className={cx("absolute bottom-9 left-1.5 max-w-[calc(100%-0.75rem)] truncate whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold text-white shadow", "bg-emerald-700")}
          >
            Đã thử · {mine.length}
          </button>
        )}
        <button type="button" onClick={() => zoomShot(s)} aria-label={`Xem lớn «${s.name}»`} title="Xem lớn" className="absolute right-1.5 top-1.5 flex h-7 w-7 items-center justify-center rounded-md bg-black/55 text-white hover:bg-black/75">
          <Maximize2 className="h-3.5 w-3.5" />
        </button>
        {renaming === s.id ? (
          <RenameBox
            name={s.name}
            onCancel={() => setRenaming(null)}
            onSave={async (name) => {
              await studioApi.updateShot(s.studio_id, s.id, { name }).catch((e: Error) => setError(e.message));
              setRenaming(null);
              await loadShots();
            }}
          />
        ) : (
          <div className="flex items-center gap-0.5 px-1.5 py-1 text-xs">
            <button type="button" onClick={toggle} className="min-w-0 flex-1 truncate text-left font-medium" title={s.name}>
              {s.name}
              {s.relight_prompt && <span className="ml-1 rounded bg-amber-100 px-1 text-[10px] text-amber-900 dark:bg-amber-900 dark:text-amber-100">prompt riêng</span>}
            </button>
            <button type="button" aria-label="Nhân bản góc" title="Nhân bản góc (giữ khung mẫu, đổi tên rồi lưu prompt riêng)" className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded hover:bg-muted" onClick={() => void duplicate(s)}>
              <Copy className="h-3.5 w-3.5" />
            </button>
            {own && (
              <button type="button" aria-label="Bỏ ghim góc" title="Bỏ ghim khỏi sản phẩm này" className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded text-red-700 hover:bg-red-50 dark:text-red-300 dark:hover:bg-red-950" onClick={() => void pin(pinnedIds.filter((x) => x !== s.id))}>
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        )}
      </div>
    );
  };

  const newest = (a: CtRenderJob, b: CtRenderJob) => b.created_at.localeCompare(a.created_at);
  const trialEl = (j: CtRenderJob) => (
    <div key={j.id} data-trial-shot={j.shot_id ?? ""} className={cx("min-w-0 rounded-lg transition", glow && glow === j.shot_id && "ring-4 ring-amber-400")}>
    <Trial job={j} shot={j.shot_id ? byId.get(j.shot_id) : undefined} ticked={tick.includes(j.id)} onTick={(v) => setTick((t) => (v ? [...t, j.id] : t.filter((x) => x !== j.id)))} onZoom={zoomTrial} reload={loadJobs} onAssets={onAssets} flash={flash} basePrompt={basePrompt} />
    </div>
  );
  const goTrials = (shotId: string) => {
    setGlow(shotId);
    document.querySelector(`[data-trial-shot="${shotId}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" });
    window.setTimeout(() => setGlow((g) => (g === shotId ? null : g)), 2500);
  };
  // Trials of listed shots first (in the shots' order), newest first within a shot; then those of shots no longer listed.
  const order = new Map(all.map((s, i) => [s.id, i]));
  const results = [...jobs].sort((a, b) => (order.get(a.shot_id ?? "") ?? 1e9) - (order.get(b.shot_id ?? "") ?? 1e9) || newest(a, b));

  const shownPrompt = prompt ?? basePrompt;
  const source = prompt !== null ? "sửa tạm cho lần chạy này" : ownPrompt ? `hệ thống · ${ownPrompt} góc đã chọn dùng prompt riêng của góc` : sets?.fabric ? `prompt chất liệu ${sets.fabric} của hệ thống` : "prompt mặc định của hệ thống";
  const runLabel = `${withAi ? "Dựng 3D + AI" : "Dựng 3D"}${picked.length ? ` ${picked.length} góc` : ""}`;

  return (
    <div className="space-y-4" data-studio-trials>
      {way !== "ai" && (
        <Step n={2} title="Chọn góc máy và ảnh thử" hint="bấm ảnh để chọn (viền xanh dương); góc đã thử có nhãn xanh lá — bấm nhãn để tới ảnh thử">
          {sets === null ? (
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> Đang tải các góc máy…
            </p>
          ) : (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <CtButton size="sm" variant="outline" disabled={!all.length} onClick={() => setPicked(all.map((s) => s.id))}>
                  <Check className="h-3.5 w-3.5" /> Chọn tất cả ({all.length})
                </CtButton>
                <CtButton size="sm" variant="outline" disabled={!picked.length} onClick={() => setPicked([])}>
                  Bỏ chọn
                </CtButton>
                {jobs.length > 0 && (
                  <>
                    <span className="ml-auto text-muted-foreground">Ảnh thử: {jobs.length}</span>
                    <CtButton size="sm" variant="outline" onClick={() => setTick(jobs.map((j) => j.id))}>
                      <Check className="h-3.5 w-3.5" /> Tích mọi ảnh thử
                    </CtButton>
                    <CtButton size="sm" variant="outline" disabled={!tick.length} onClick={() => setTick([])}>
                      Bỏ tích
                    </CtButton>
                  </>
                )}
              </div>
              <div>
                <div className="mb-1.5 text-xs font-semibold text-muted-foreground">Góc của product base {baseReady.length ? `(${baseReady.length})` : ""}</div>
                {baseReady.length ? (
                  <div className={GRID}>{baseReady.map((s) => card(s, false))}</div>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    Base chưa gắn góc nào sẵn sàng
                    {sets.base_product_id && (
                      <>
                        {" "}
                        —{" "}
                        <a href={`/base-products/${sets.base_product_id}`} className="font-medium text-foreground underline">
                          gắn ở trang product base
                        </a>{" "}
                        hoặc ở mục Studio 3D, hoặc thêm góc riêng cho sản phẩm này ngay dưới.
                      </>
                    )}
                  </p>
                )}
              </div>
              <div>
                <div className="mb-1.5 text-xs font-semibold text-muted-foreground">Góc riêng của sản phẩm này {pinned.length ? `(${pinned.length})` : ""}</div>
                {pinned.length > 0 && <div className={cx(GRID, "mb-2")}>{pinned.map((s) => card(s, true))}</div>}
                <CtButton size="sm" variant="outline" onClick={() => setAdding((v) => !v)} aria-expanded={adding}>
                  <Plus className="h-3.5 w-3.5" /> Thêm góc khác…
                </CtButton>
                {adding && <AddShots taken={[...baseReady.map((s) => s.id), ...pinnedIds]} onPick={(id) => void pin([...pinnedIds, id])} />}
              </div>
              {results.length > 0 && (
                <div className="border-t pt-3">
                  <div className="mb-2 text-xs font-semibold text-muted-foreground">Ảnh thử ({results.length}) — mới nhất trước trong từng góc</div>
                  <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">{results.map(trialEl)}</div>
                </div>
              )}
              {!withAi && !tick.length && (
                <Bar>
                  <span>{picked.length ? `${picked.length} góc đã chọn · miễn phí · ~35 giây/góc` : "Chưa chọn góc nào."}</span>
                  <CtButton size="md" variant="accent" className="ml-auto" disabled={!picked.length || starting} onClick={() => void start()}>
                    {starting ? <Loader2 className="h-4 w-4 animate-spin" /> : <ImagePlus className="h-4 w-4" />} {runLabel}
                  </CtButton>
                </Bar>
              )}
            </div>
          )}
        </Step>
      )}

      {withAi && (
        <Step n={3} title="Prompt AI làm lại ánh sáng" hint={`đang dùng: ${source}`}>
          <div className="space-y-3 text-xs">
            <CtTextarea value={shownPrompt} onChange={(e) => setPrompt(e.target.value)} rows={4} className="text-xs" aria-label="Prompt AI làm lại ánh sáng" />
            <div className="flex flex-wrap gap-2">
              {prompt !== null && (
                <CtButton size="sm" variant="outline" onClick={() => setPrompt(null)}>
                  <RotateCcw className="h-3.5 w-3.5" /> Về prompt mặc định
                </CtButton>
              )}
              <span className="self-center text-muted-foreground">
                {prompt !== null ? "Sửa ở đây là dùng cho mọi góc đã chọn ở lần chạy này (góc có prompt riêng cũng bị thay)." : "Không sửa thì góc nào có prompt riêng dùng prompt riêng, còn lại dùng prompt hệ thống này."}
              </span>
            </div>
            <div className="rounded-lg border border-dashed p-3">
              <label className="mb-1 block font-semibold" htmlFor="mix-scene">
                Ghi thêm bối cảnh (không bắt buộc) — nối vào cuối prompt
              </label>
              <CtTextarea id="mix-scene" value={scene} onChange={(e) => setScene(e.target.value)} rows={2} className="text-xs" placeholder="vd: buổi sáng nắng ấm, tông kem, có tách cà phê trên bàn đầu giường" />
              {scenes.length > 0 && (
                <div className="mt-2">
                  <div className="mb-1 text-muted-foreground">Lấy từ prompt mockup AI của sản phẩm (tab «Từ prompt»):</div>
                  <div className="flex flex-wrap gap-1.5">
                    {scenes.slice(0, 8).map((sc, i) => (
                      <button key={i} type="button" onClick={() => setScene(sc)} title={sc} className={cx("max-w-full truncate rounded-full border px-2.5 py-1 text-left sm:max-w-[22rem]", scene === sc ? "border-sky-600 bg-sky-50 text-sky-900 dark:bg-sky-950 dark:text-sky-100" : "hover:bg-accent")}>
                        {i + 1}. {sc}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
          {!tick.length && <Bar>
            <span>{picked.length ? `${picked.length} góc · tốn ${picked.length} lượt ảnh GPT · ~75 giây/góc` : "Chọn góc ở bước 2 trước."}</span>
            <CtButton size="md" variant="accent" className="ml-auto" disabled={!picked.length || starting || !shownPrompt.trim()} onClick={() => void start()}>
              {starting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />} {runLabel}
            </CtButton>
          </Bar>}
        </Step>
      )}

      {error && <p className="text-xs text-red-700 dark:text-red-300">{error}</p>}

      {way !== "ai" && (
        <>
          {tick.length > 0 && (
            <Bar>
              <span className="font-medium">{tick.length} ảnh thử đã chọn</span>
              <CtButton size="sm" variant="accent" disabled={!!bulk || !canGen.length} onClick={() => void runBulk("gen", (j) => studioApi.relightAgain(j.id, (j.input as Inp).prompt), `Đã gửi ${canGen.length} lượt Gen AI`)} title="Làm lại ảnh AI cho các ảnh thử đã chọn, mỗi ảnh với prompt nó đang dùng">
                {bulk === "gen" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />} Gen AI cho {canGen.length} góc ({canGen.length} lượt)
              </CtButton>
              {canPaste.length > 0 && (
                <CtButton size="sm" variant="outline" disabled={!!bulk} onClick={() => void runBulk("paste", async (j) => { if (canPaste.includes(j)) await studioApi.repaste(j.id, "ai"); }, `Đã đổi ${canPaste.length} ảnh về ảnh AI gốc`)} title="Dùng nguyên ảnh AI đã vẽ (không dán mặt in Blender) — không tốn lượt GPT. Ảnh làm trước 18/12 đang là bản dán">
                  {bulk === "paste" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RotateCcw className="h-3.5 w-3.5" />} Về ảnh AI gốc cho {canPaste.length} ảnh (miễn phí)
                </CtButton>
              )}
              <CtButton
                size="sm"
                variant="outline"
                disabled={!!bulk || !canAdopt.length}
                onClick={() =>
                  void runBulk(
                    "adopt",
                    async (j) => {
                      const r = j.result as Res;
                      const pick = r.relight_url ? "relight" : r.mockup ? "blender" : null;
                      if (!pick) return;
                      const a = await studioApi.adopt(j.id, pick);
                      if (a.asset) onAssets([a.asset]);
                    },
                    "Đã đưa vào Mockups",
                  )
                }
                title="Có ảnh AI thì đưa ảnh AI, chưa có thì đưa ảnh Blender"
              >
                {bulk === "adopt" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />} Đưa {canAdopt.length} ảnh vào mockup
              </CtButton>
              <CtButton size="sm" variant="soft-danger" className="ml-auto" disabled={!!bulk} onClick={() => void runBulk("x", (j) => studioApi.dismiss(j.id), "Đã bỏ các ảnh thử")}>
                <X className="h-3.5 w-3.5" /> Bỏ {tick.length}
              </CtButton>
            </Bar>
          )}
        </>
      )}
      <CtLightbox images={zoom?.images ?? []} index={zoom ? zoom.i : null} onIndex={(i) => setZoom((z) => (z && i !== null ? { ...z, i } : null))} />
    </div>
  );
}

function RenameBox({ name, onSave, onCancel }: { name: string; onSave: (n: string) => Promise<void>; onCancel: () => void }) {
  const [v, setV] = useState(name);
  return (
    <form
      className="flex items-center gap-0.5 p-0.5"
      onSubmit={(e) => {
        e.preventDefault();
        if (v.trim()) void onSave(v.trim());
      }}
    >
      {/* eslint-disable-next-line jsx-a11y/no-autofocus -- the copy was just made: type its name */}
      <input autoFocus value={v} onChange={(e) => setV(e.target.value)} onFocus={(e) => e.currentTarget.select()} aria-label="Tên góc" className="h-6 min-w-0 flex-1 rounded border bg-background px-1 text-xs" />
      <button type="submit" aria-label="Lưu tên" className="inline-flex h-6 w-6 items-center justify-center rounded hover:bg-muted">
        <Check className="h-3.5 w-3.5" />
      </button>
      <button type="button" aria-label="Huỷ đổi tên" className="inline-flex h-6 w-6 items-center justify-center rounded hover:bg-muted" onClick={onCancel}>
        <X className="h-3.5 w-3.5" />
      </button>
    </form>
  );
}

/** Every ready shot of every studio in one grid like the base's (studio name as a label on the card) — a click pins it. */
function AddShots({ taken, onPick }: { taken: string[]; onPick: (id: string) => void }) {
  const [all, setAll] = useState<ShotWithStudio[] | null>(null);
  const [place, setPlace] = useState("");
  useEffect(() => {
    void studioApi.readyShots().then(setAll, () => setAll([]));
  }, []);
  const places = useMemo(() => [...new Set((all ?? []).map((s) => s.studio?.config?.place ?? "").filter(Boolean))], [all]);
  const shown = (all ?? []).filter((s) => !taken.includes(s.id) && (!place || s.studio?.config?.place === place));
  return (
    <div className="mt-2 rounded-md border p-2">
      <div className="mb-2 flex flex-wrap items-center gap-2 text-xs">
        <span className="font-medium">Mọi góc sẵn sàng của mọi studio — bấm để ghim vào sản phẩm này</span>
        {places.length > 1 && (
          <select value={place} onChange={(e) => setPlace(e.target.value)} aria-label="Lọc theo chỗ đặt chăn" className="ml-auto h-7 rounded border bg-background px-1">
            <option value="">Mọi chỗ đặt</option>
            {places.map((p) => (
              <option key={p} value={p}>
                {PLACE[p] ?? p}
              </option>
            ))}
          </select>
        )}
      </div>
      {all === null ? (
        <Loader2 className="h-4 w-4 animate-spin" />
      ) : shown.length === 0 ? (
        <p className="text-xs text-muted-foreground">Không còn góc nào khác.</p>
      ) : (
        <div className={GRID}>
          {shown.map((s) => (
            <button key={s.id} type="button" onClick={() => onPick(s.id)} className="relative overflow-hidden rounded-lg border-2 border-transparent bg-background text-left ring-1 ring-border transition hover:ring-foreground/40" title={`Ghim «${s.name}» (${s.studio?.name ?? "Studio"})`}>
              {/* eslint-disable-next-line @next/next/no-img-element -- our R2 picture */}
              <img src={s.template.image} alt={s.name} className="aspect-[4/5] w-full object-cover" />
              <span className="absolute left-1.5 top-1.5 max-w-[calc(100%-0.75rem)] truncate rounded-full bg-black/65 px-2 py-0.5 text-[11px] font-medium text-white">{s.studio?.name ?? "Studio"}</span>
              <span className="flex items-center gap-1 px-1.5 py-1 text-xs">
                <Plus className="h-3.5 w-3.5 shrink-0" />
                <span className="min-w-0 flex-1 truncate font-medium">{s.name}</span>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

const PLACE: Record<string, string> = { bed: "Trên giường", sofa: "Trên sofa", rack: "Giá treo", table: "Trên bàn", fold: "Gập chồng" };

function Trial({ job, shot, ticked, onTick, onZoom, reload, onAssets, flash, basePrompt }: { job: CtRenderJob; basePrompt: string; shot?: Shot; ticked: boolean; onTick: (v: boolean) => void; onZoom: (url: string) => void; reload: () => Promise<void>; onAssets: (a: CtAsset[]) => void; flash: (m: string) => void }) {
  const r = job.result as Res;
  const inp = job.input as Inp;
  const used = inp.prompt || shot?.relight_prompt || basePrompt;
  const [prompt, setPrompt] = useState(used);
  const [busy, setBusy] = useState("");
  useEffect(() => setPrompt(used), [used]);
  const failed = job.status === "failed" || job.status === "cancelled";
  const blenderWait = !failed && !r.mockup;
  const aiState = r.relight === "running" ? "running" : r.relight?.startsWith("failed") ? "failed" : r.relight_url ? "done" : inp.relight ? (blenderWait ? "waiting" : "running") : "none";
  const level = prompt !== used ? "temp" : (inp.prompt_level ?? "system");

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
      if (a.asset && !a.already) onAssets([a.asset]);
      flash(a.already ? "Ảnh này đang có trong Mockups rồi" : "Đã thêm vào Mockups");
    });

  const pic = (label: string, url: string | null | undefined, state: string, pick: "blender" | "relight") => (
    <figure className="min-w-0">
      <figcaption className="mb-1 text-xs font-medium">{label}</figcaption>
      <div className="flex aspect-[4/5] items-center justify-center overflow-hidden rounded-md border bg-muted text-xs text-foreground">
        {url && state === "done" ? (
          <button type="button" onClick={() => onZoom(url)} title="Xem lớn" aria-label={`Xem lớn: ${label}`} className="h-full w-full cursor-zoom-in">
            {/* eslint-disable-next-line @next/next/no-img-element -- our R2 picture */}
            <img src={url} alt={label} className="h-full w-full object-cover" />
          </button>
        ) : state === "failed" ? (
          <span className="p-2 text-center text-red-700 dark:text-red-300">Hỏng: {pick === "relight" ? r.relight?.slice(8) : job.error}</span>
        ) : state === "none" ? (
          <span className="p-2 text-center">Chưa làm — bấm «Gen AI» bên dưới (1 lượt)</span>
        ) : (
          <span className="flex flex-col items-center gap-1 p-2 text-center">
            <Loader2 className="h-5 w-5 animate-spin" />
            {state === "waiting" ? "Chờ ảnh Blender…" : pick === "relight" ? "AI đang làm lại ánh sáng (~75 giây)…" : job.status === "pending" ? "Đang chờ máy dựng…" : "Máy dựng đang dán design (~35 giây)…"}
          </span>
        )}
      </div>
      {url && state === "done" && (
        <CtButton size="sm" variant="outline" className="mt-1.5 w-full" disabled={busy === pick} onClick={() => void adopt(pick)}>
          {busy === pick ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />} Đưa vào mockup
        </CtButton>
      )}
    </figure>
  );

  return (
    <div className={cx("min-w-0 rounded-lg border-2 bg-background p-3", ticked ? "border-sky-600 dark:border-sky-400" : "border-border")}>
      <div className="mb-2 flex items-center gap-2 text-xs">
        <input type="checkbox" checked={ticked} onChange={(e) => onTick(e.target.checked)} aria-label="Chọn ảnh thử này" className="h-4 w-4 shrink-0 accent-sky-600" />
        <span className="min-w-0 flex-1 truncate font-semibold">{shot ? `${shot.studio?.name ?? ""} · ${shot.name}` : inp.shot_name ?? "Góc"}</span>
        <span className="shrink-0 text-muted-foreground">{new Date(job.created_at).toLocaleString("vi-VN", { hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit" })}</span>
        <CtButton size="sm" variant="soft-danger" disabled={busy === "x"} onClick={() => void act("x", () => studioApi.dismiss(job.id))} title="Bỏ lần thử này (ảnh đã đưa vào Mockups vẫn giữ)">
          <X className="h-3.5 w-3.5" /> Bỏ
        </CtButton>
      </div>
      <div className="grid grid-cols-2 gap-2">
        {pic("Blender thô", r.mockup, failed ? "failed" : r.mockup ? "done" : "running", "blender")}
        {pic("AI làm lại ánh sáng", r.relight_url, failed ? "failed" : aiState, "relight")}
      </div>
      <div className="mt-3 space-y-1.5 text-xs">
        <div className="text-muted-foreground">Prompt AI — {LEVEL[level] ?? LEVEL.system}</div>
        <CtTextarea value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={3} className="text-xs" aria-label="Prompt AI làm lại ánh sáng" />
        <div className="flex flex-wrap gap-1.5">
          <CtButton size="sm" variant="accent" disabled={!r.mockup || r.relight === "running" || busy === "re" || !prompt.trim()} onClick={() => void act("re", () => studioApi.relightAgain(job.id, prompt))} title="Làm ảnh AI của góc này với prompt trong ô — tốn 1 lượt ảnh GPT">
            {busy === "re" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />} Gen AI (1 lượt)
          </CtButton>
          {r.relight_raw && r.relight_url && r.relight !== "running" && (["ai", "paste"] as const).map((m) => (
            <CtButton
              key={m}
              size="sm"
              variant="outline"
              disabled={busy === "paste"}
              onClick={() =>
                void act("paste", async () => {
                  const p = await studioApi.repaste(job.id, m);
                  const what = m === "ai" ? "Đã dùng ảnh AI gốc" : "Đã dán mặt in Blender";
                  flash(p.mockups_updated.length ? `${what} — cập nhật ${p.mockups_updated.length} ảnh trong Mockups` : what);
                })
              }
              title={m === "ai" ? "Dùng nguyên ảnh AI đã vẽ — vải thật, design lệch rất ít. Không tốn lượt GPT" : "Dán mặt in Blender lên ảnh AI — chỉ khi AI vẽ sai chữ/hình. Không tốn lượt GPT"}
            >
              {busy === "paste" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RotateCcw className="h-3.5 w-3.5" />} {m === "ai" ? "Ảnh AI gốc" : "Dán mặt in Blender"} (miễn phí)
            </CtButton>
          ))}
          {shot && (
            <CtButton
              size="sm"
              variant="outline"
              disabled={busy === "save" || !prompt.trim()}
              onClick={() =>
                void act("save", async () => {
                  await studioApi.setShotPrompt(shot.studio_id, shot.id, isSystemRelightPrompt(prompt) ? "" : prompt);
                  flash(`Đã lưu prompt cho góc «${shot.name}» — mọi sản phẩm thử góc này sẽ dùng`);
                })
              }
              title="Mọi sản phẩm thử trên góc này sẽ dùng prompt trong ô"
            >
              {busy === "save" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />} Lưu làm prompt của góc
            </CtButton>
          )}
          {prompt !== basePrompt && (
            <CtButton size="sm" variant="ghost" onClick={() => setPrompt(basePrompt)}>
              <RotateCcw className="h-3.5 w-3.5" /> Về mặc định
            </CtButton>
          )}
        </div>
      </div>
    </div>
  );
}
