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
import { Check, Copy, ImagePlus, Loader2, Plus, RotateCcw, Save, X } from "lucide-react";
import type { CtAsset, CtProduct } from "../../types";
import type { CtRenderJob } from "../../types/studio";
import { studioApi, type ProductShots, type ShotWithStudio } from "../../lib/studio-api";
import { RELIGHT_PROMPT } from "../../lib/studio-prompts";
import { CtButton, CtTextarea, cx } from "../ui";

type Shot = ShotWithStudio;
type Res = { mockup?: string; relight?: string | null; relight_url?: string | null; adopted_blender?: string; adopted_relight?: string; dismissed?: boolean };
type Inp = { trial?: boolean; relight?: boolean; prompt?: string; prompt_level?: string; shot_name?: string };

const LEVEL: Record<string, string> = { system: "prompt mặc định của hệ thống", shot: "prompt riêng của góc này", temp: "prompt sửa riêng cho lần thử này" };

export type MockupWay = "ai" | "3d" | "mix";

/**
 * The 3D side of the mockup block (ai-mockups.tsx "Tạo mockup" tabs, asked 2026-12-15): way "3d" = Blender only,
 * "mix" = Blender + GPT relight; way "ai" shows only the tries list. Shots: the base's (inherited) + the product's own
 * pinned ones (ct_product_shots, migration 049) + "Thêm góc khác…" = any ready shot of any studio.
 */
export function StudioTrials({ product, way, onAssets, flash }: { product: CtProduct; way: MockupWay; onAssets: (a: CtAsset[]) => void; flash: (m: string) => void }) {
  const [sets, setSets] = useState<ProductShots | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [jobs, setJobs] = useState<CtRenderJob[]>([]);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const withAi = way === "mix";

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
  const pinned = sets?.pinned ?? [];
  const byId = useMemo(() => new Map([...(sets?.base ?? []), ...pinned].map((s) => [s.id, s])), [sets, pinned]);
  const calls = withAi ? picked.length : 0;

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

  const card = (s: ShotWithStudio, own: boolean) => {
    const on = picked.includes(s.id);
    return (
      <div key={s.id} className={cx("overflow-hidden rounded-md border", on ? "border-sky-600 ring-2 ring-sky-600" : "")}>
        <button type="button" aria-pressed={on} onClick={() => setPicked((p) => (on ? p.filter((x) => x !== s.id) : [...p, s.id]))} className="relative block w-full text-left" title={`${s.studio?.name ?? ""} · ${s.name}`}>
          {/* eslint-disable-next-line @next/next/no-img-element -- our R2 picture */}
          <img src={s.template.image} alt={s.name} className="aspect-[4/5] w-full object-cover" />
          <span className={cx("absolute right-1 top-1 flex h-6 w-6 items-center justify-center rounded border", on ? "border-sky-600 bg-sky-600 text-white" : "border-neutral-500 bg-white text-transparent")}>
            <Check className="h-4 w-4" />
          </span>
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
          <div className="flex items-center gap-0.5 px-1 py-0.5 text-xs">
            <span className="min-w-0 flex-1 truncate" title={s.name}>
              {s.name}
            </span>
            <button type="button" aria-label="Nhân bản góc" title="Nhân bản góc (giữ khung mẫu, đổi tên rồi lưu prompt riêng)" className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded hover:bg-muted" onClick={() => void duplicate(s)}>
              <Copy className="h-3.5 w-3.5" />
            </button>
            {own && (
              <button type="button" aria-label="Bỏ ghim góc" title="Bỏ ghim khỏi sản phẩm này" className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded hover:bg-muted" onClick={() => void pin(pinnedIds.filter((x) => x !== s.id))}>
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-3" data-studio-trials>
      {way !== "ai" && (
        <div className="space-y-3">
          {sets === null ? (
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> Đang tải các góc máy…
            </p>
          ) : (
            <>
              <div>
                <div className="mb-1 text-xs font-medium">Góc của product base {baseReady.length ? `(${baseReady.length})` : ""}</div>
                {baseReady.length ? (
                  <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">{baseReady.map((s) => card(s, false))}</div>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    Base chưa gắn góc nào sẵn sàng
                    {sets.base_product_id && (
                      <>
                        {" "}
                        —{" "}
                        <a href={`/base-products/${sets.base_product_id}`} target="_blank" rel="noreferrer" className="font-medium text-foreground underline">
                          gắn ở trang product base
                        </a>{" "}
                        (mọi sản phẩm cùng base dùng), hoặc thêm góc riêng cho sản phẩm này ngay dưới.
                      </>
                    )}
                  </p>
                )}
              </div>
              <div>
                <div className="mb-1 text-xs font-medium">Góc riêng của sản phẩm này {pinned.length ? `(${pinned.length})` : ""}</div>
                {pinned.length > 0 && <div className="mb-2 grid grid-cols-3 gap-2 sm:grid-cols-4">{pinned.map((s) => card(s, true))}</div>}
                <CtButton size="sm" variant="outline" onClick={() => setAdding((v) => !v)} aria-expanded={adding}>
                  <Plus className="h-3.5 w-3.5" /> Thêm góc khác…
                </CtButton>
                {adding && <AddShots taken={[...baseReady.map((s) => s.id), ...pinnedIds]} onPick={(id) => void pin([...pinnedIds, id])} />}
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border bg-muted/40 px-2 py-1.5 text-xs">
                <span>{picked.length === 0 ? "Bấm ảnh để chọn một hay nhiều góc." : calls ? `${picked.length} góc · tốn ${calls} lượt ảnh GPT.` : `${picked.length} góc · miễn phí.`}</span>
                <CtButton size="sm" variant="primary" className="ml-auto" disabled={!picked.length || starting} onClick={() => void start()}>
                  {starting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ImagePlus className="h-3.5 w-3.5" />} {withAi ? "Dựng 3D + AI" : "Dựng 3D"} {picked.length ? `${picked.length} góc` : ""}
                </CtButton>
              </div>
            </>
          )}
        </div>
      )}
      {error && <p className="text-xs text-red-700 dark:text-red-300">{error}</p>}
      {jobs.length > 0 && (
        <div className="space-y-3">
          <div className="text-sm font-semibold">Ảnh thử 3D ({jobs.length}) — chọn ảnh nào thì bấm «Đưa vào mockup»</div>
          {jobs.map((j) => (
            <Trial key={j.id} job={j} shot={j.shot_id ? byId.get(j.shot_id) : undefined} reload={loadJobs} onAssets={onAssets} flash={flash} />
          ))}
        </div>
      )}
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

/** Every ready shot of every studio, grouped by studio, filtered by place / size — a click pins it to the product. */
function AddShots({ taken, onPick }: { taken: string[]; onPick: (id: string) => void }) {
  const [all, setAll] = useState<ShotWithStudio[] | null>(null);
  const [place, setPlace] = useState("");
  useEffect(() => {
    void studioApi.readyShots().then(setAll, () => setAll([]));
  }, []);
  const places = useMemo(() => [...new Set((all ?? []).map((s) => s.studio?.config?.place ?? "").filter(Boolean))], [all]);
  const shown = (all ?? []).filter((s) => !taken.includes(s.id) && (!place || s.studio?.config?.place === place));
  const groups = new Map<string, ShotWithStudio[]>();
  for (const s of shown) groups.set(s.studio?.name ?? "Studio", [...(groups.get(s.studio?.name ?? "Studio") ?? []), s]);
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
        [...groups].map(([name, list]) => (
          <div key={name} className="mb-2">
            <div className="mb-1 text-xs text-muted-foreground">{name}</div>
            <div className="grid grid-cols-4 gap-1.5 sm:grid-cols-6">
              {list.map((s) => (
                <button key={s.id} type="button" onClick={() => onPick(s.id)} className="overflow-hidden rounded border text-left hover:border-foreground/50" title={`Ghim «${s.name}»`}>
                  {/* eslint-disable-next-line @next/next/no-img-element -- our R2 picture */}
                  <img src={s.template.image} alt={s.name} className="aspect-[4/5] w-full object-cover" />
                  <span className="block truncate px-1 py-0.5 text-[11px]">{s.name}</span>
                </button>
              ))}
            </div>
          </div>
        ))
      )}
    </div>
  );
}

const PLACE: Record<string, string> = { bed: "Trên giường", sofa: "Trên sofa", rack: "Giá treo", table: "Trên bàn", fold: "Gập chồng" };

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
        <span className="min-w-0 flex-1 truncate font-medium">{shot ? `${shot.studio?.name ?? ""} · ${shot.name}` : inp.shot_name ?? "Góc"}</span>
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
