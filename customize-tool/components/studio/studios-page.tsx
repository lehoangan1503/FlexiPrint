"use client";

/**
 * "Studio 3D" in the main menu (asked 2026-12-15: "Thêm một mục quản lý các file 3D … dựng 3D thẳng từ flexiprint …
 * bảo AI thao tác chính xác với bản 3D nào, sửa cái gì"). /studios = every studio (code S<n>, thumbnail, parameters,
 * shots, bases, files); /studios/<id> = one studio: the 3D viewer + shots (StudioPanel), rename / duplicate / delete,
 * parameters "Lưu & dựng lại", bases, the scene's objects and the deep edits. Same API as the MCP tools find_studio,
 * update_studio_params, list_studio_objects, set_studio_edits, duplicate_studio (server/studios.ts).
 */

import { useCallback, useEffect, useState } from "react";
import {
  ArrowLeft,
  Bot,
  Box,
  Copy,
  Download,
  FileUp,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Trash2,
  X,
} from "lucide-react";
import { ThemeToggle } from "@/components/theme-toggle";
import {
  CT_STUDIO_ASSETS,
  type CtStudioConfig,
  type CtStudioDetail,
  type CtStudioEdit,
  type CtStudioSummary,
} from "../../types/studio";
import { studioApi } from "../../lib/studio-api";
import { ctApi } from "../../lib/api-client";
import { CtButton, CtInput, CtLightbox, CtSelect, cx } from "../ui";
import { ctConfirm, ctPrompt } from "../dialogs";
import { StudioPanel } from "../base/base-studio-section";
import {
  AgentForm,
  NewStudioChoice,
  UploadForm,
  VersionsCard,
  WorkCard,
  sourceBadge,
} from "./studio-files";

const PLACES = [
  { value: "bed", label: "Trên giường" },
  { value: "sofa", label: "Vắt lưng sofa" },
  { value: "rack", label: "Trên giá treo" },
  { value: "table", label: "Trải trên bàn gỗ" },
  { value: "fold", label: "Gập chồng trên ghế băng" },
];
const BEDSTYLES = [
  { value: "auto", label: "Trải tự nhiên" },
  { value: "flat", label: "Trải phẳng" },
  { value: "fold", label: "Gập cuối giường" },
  { value: "corner", label: "Lật góc" },
  { value: "skew", label: "Xéo" },
];
const SIZES = ["60x80", "50x60", "30x40"].map((v) => ({
  value: v,
  label: `Chăn ${v}`,
}));
const FABRICS = [
  { value: "sherpa", label: "Sherpa" },
  { value: "fleece", label: "Fleece" },
];
const placeLabel = (v?: string) =>
  PLACES.find((p) => p.value === v)?.label ?? v ?? "—";
const mb = (n?: number) => (n ? `${(n / 1048576).toFixed(1)} MB` : null);
const BUILD: Record<string, string> = {
  pending: "đang chờ máy dựng",
  running: "đang dựng",
  done: "đã dựng",
  failed: "dựng hỏng",
  cancelled: "đã huỷ",
};

function Header({ back, title }: { back: string; title: string }) {
  return (
    <header className="sticky top-0 z-20 border-b bg-background/95 backdrop-blur">
      <div className="mx-auto flex max-w-7xl items-center gap-2 px-3 py-2 sm:px-4">
        <a
          href={back}
          className="inline-flex h-10 min-w-10 items-center justify-center rounded-md px-2 text-sm text-muted-foreground hover:bg-accent hover:text-foreground"
          aria-label="Quay lại"
        >
          <ArrowLeft className="h-4 w-4" />
        </a>
        <Box className="h-5 w-5 text-sky-600 dark:text-sky-400" />
        <h1 className="min-w-0 truncate text-base font-semibold sm:text-lg">
          {title}
        </h1>
        <div className="ml-auto">
          <ThemeToggle />
        </div>
      </div>
    </header>
  );
}

/** The parameters a scene is built from (create + "Lưu & dựng lại"). */
function ParamsForm({
  value,
  onChange,
}: {
  value: CtStudioConfig;
  onChange: (c: CtStudioConfig) => void;
}) {
  const set = (patch: Partial<CtStudioConfig>) =>
    onChange({ ...value, ...patch });
  const seed = value.seeds?.[0] ?? 1;
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
      <Labeled label="Chỗ đặt chăn">
        <CtSelect<string>
          value={value.place ?? "bed"}
          onChange={(v) => set({ place: v })}
          ariaLabel="Chỗ đặt chăn"
          options={PLACES}
        />
      </Labeled>
      {(value.place ?? "bed") === "bed" && (
        <Labeled label="Kiểu trải giường">
          <CtSelect<string>
            value={value.bedstyle ?? "auto"}
            onChange={(v) => set({ bedstyle: v })}
            ariaLabel="Kiểu trải giường"
            options={BEDSTYLES}
          />
        </Labeled>
      )}
      <Labeled label="Cỡ chăn">
        <CtSelect<string>
          value={value.size ?? "60x80"}
          onChange={(v) => set({ size: v })}
          ariaLabel="Cỡ chăn"
          options={SIZES}
        />
      </Labeled>
      <Labeled label="Chất vải">
        <CtSelect<string>
          value={value.fabric ?? "sherpa"}
          onChange={(v) => set({ fabric: v })}
          ariaLabel="Chất vải"
          options={FABRICS}
        />
      </Labeled>
      <Labeled label="Seed (cách chăn rủ)">
        <CtInput
          type="number"
          min={0}
          value={seed}
          onChange={(e) =>
            set({
              seeds: [
                Math.max(0, Math.round(Number(e.target.value) || 0)),
                ...(value.seeds ?? []).slice(1),
              ],
              glb_seed: undefined,
            })
          }
          aria-label="Seed"
        />
      </Labeled>
      <Labeled label={`Giờ nắng: ${value.sun_hour ?? 15}h`}>
        <input
          type="range"
          min={9}
          max={17}
          step={0.5}
          value={value.sun_hour ?? 15}
          onChange={(e) => set({ sun_hour: Number(e.target.value) })}
          className="h-10 w-full accent-sky-600"
          aria-label="Giờ nắng"
        />
      </Labeled>
      <Labeled label={`Xê dịch ngẫu nhiên: ${value.jitter ?? 0}`}>
        <input
          type="range"
          min={0}
          max={3}
          step={0.5}
          value={value.jitter ?? 0}
          onChange={(e) => set({ jitter: Number(e.target.value) })}
          className="h-10 w-full accent-sky-600"
          aria-label="Xê dịch ngẫu nhiên"
        />
      </Labeled>
    </div>
  );
}

function Labeled({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <label className="flex flex-col gap-1 text-xs font-medium text-foreground/80">
      {label}
      {children}
    </label>
  );
}

function Card({
  title,
  hint,
  right,
  children,
}: {
  title: string;
  hint?: string;
  right?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-xl border bg-card p-4 shadow-sm">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-semibold">{title}</h2>
        {hint && <span className="text-xs text-foreground/70">{hint}</span>}
        <div className="ml-auto flex flex-wrap items-center gap-2">{right}</div>
      </div>
      {children}
    </section>
  );
}

/* ------------------------------------------------------------------ /studios */

export function StudiosView() {
  const [list, setList] = useState<CtStudioSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [zoom, setZoom] = useState<string | null>(null);
  const load = useCallback(
    () =>
      studioApi.summaries().then(setList, (e: Error) => setError(e.message)),
    [],
  );
  useEffect(() => void load(), [load]);
  const busy = list?.some(
    (s) =>
      s.build && (s.build.status === "pending" || s.build.status === "running"),
  );
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => void load(), 10000);
    return () => clearInterval(t);
  }, [busy, load]);

  return (
    <div className="min-h-screen bg-muted/30">
      <Header back="/dashboard" title="Studio 3D" />
      <main className="mx-auto flex max-w-7xl flex-col gap-4 px-3 py-4 sm:px-4">
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-sm text-foreground/80">
            Mỗi studio là một cảnh Blender để chụp mockup. Mã «S…» là tên gọi
            tắt — bảo AI «sửa S3» là nó tìm đúng bản.
          </p>
          <CtButton
            variant="accent"
            className="ml-auto"
            onClick={() => setCreating((v) => !v)}
          >
            <Plus className="h-4 w-4" /> Studio mới
          </CtButton>
        </div>
        {creating && <NewStudioForm onCancel={() => setCreating(false)} />}
        {error && (
          <p className="text-sm text-red-700 dark:text-red-300">{error}</p>
        )}
        {!list && !error && (
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        )}
        {list && list.length === 0 && (
          <p className="text-sm text-foreground/75">Chưa có studio nào.</p>
        )}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {list?.map((s) => (
            <article
              key={s.id}
              className="flex flex-col overflow-hidden rounded-xl border bg-card shadow-sm"
            >
              <button
                type="button"
                className="relative aspect-[4/3] bg-muted"
                onClick={() => s.thumb && setZoom(s.thumb)}
                aria-label="Xem ảnh lớn"
                disabled={!s.thumb}
              >
                {s.thumb ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={s.thumb}
                    alt={s.name}
                    className="h-full w-full object-cover"
                    loading="lazy"
                  />
                ) : (
                  <span className="flex h-full items-center justify-center text-xs text-foreground/60">
                    Chưa có ảnh góc
                  </span>
                )}
                <span className="absolute left-2 top-2 rounded-md bg-sky-600 px-2 py-0.5 text-xs font-bold text-white shadow">
                  S{s.code}
                </span>
                {s.source && s.source !== "script" && sourceBadge(s) && (
                  <span className="absolute right-2 top-2 rounded-md bg-violet-700 px-2 py-0.5 text-xs font-semibold text-white shadow">
                    {sourceBadge(s)}
                  </span>
                )}
              </button>
              <a
                href={`/studios/${s.id}`}
                className="flex flex-1 flex-col gap-1.5 p-3 hover:bg-accent/40"
              >
                <h3 className="text-sm font-semibold">{s.name}</h3>
                <p className="text-xs text-foreground/80">
                  {s.source && s.source !== "script"
                    ? `${s.source === "agent" ? "Agent dựng" : "File nạp"} · mặt in «${s.print_object ?? "?"}» · bản ${s.version}`
                    : null}
                </p>
                <p
                  className={cx(
                    "text-xs text-foreground/80",
                    s.source && s.source !== "script" && "hidden",
                  )}
                >
                  {placeLabel(s.config.place)} · chăn {s.config.size ?? "60x80"}{" "}
                  · {s.config.fabric ?? "sherpa"} · seed{" "}
                  {s.config.glb_seed ?? s.config.seeds?.[0] ?? 1} · nắng{" "}
                  {s.config.sun_hour ?? 15}h
                </p>
                <p className="text-xs text-foreground/80">
                  Góc máy: {s.ready_shots}/{s.shots} sẵn sàng ·{" "}
                  {s.bases.length
                    ? `Base: ${s.bases.map((b) => b.name).join(", ")}`
                    : "chưa gắn base"}
                </p>
                <div className="mt-auto flex flex-wrap items-center gap-1.5 pt-1 text-xs">
                  <FileBadge
                    ok={!!s.glb_url}
                    label={s.glb_url ? "có file 3D" : "chưa có file"}
                  />
                  {s.build && s.build.status !== "done" && (
                    <FileBadge
                      ok={s.build.status !== "failed"}
                      label={BUILD[s.build.status] ?? s.build.status}
                    />
                  )}
                  {mb(
                    (s.files_bytes?.blend ?? 0) + (s.files_bytes?.glb ?? 0),
                  ) && (
                    <span className="text-foreground/70">
                      {mb(
                        (s.files_bytes?.blend ?? 0) + (s.files_bytes?.glb ?? 0),
                      )}
                    </span>
                  )}
                  <span className="ml-auto text-foreground/70">
                    {new Date(s.updated_at).toLocaleDateString("vi-VN")}
                  </span>
                </div>
              </a>
            </article>
          ))}
        </div>
      </main>
      <CtLightbox
        images={zoom ? [{ url: zoom }] : []}
        index={zoom ? 0 : null}
        onIndex={(i) => i === null && setZoom(null)}
      />
    </div>
  );
}

function FileBadge({ ok, label }: { ok: boolean; label: string }) {
  return (
    <span
      className={cx(
        "rounded-full border px-2 py-0.5 font-medium",
        ok
          ? "border-emerald-600/40 bg-emerald-50 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200"
          : "border-amber-600/40 bg-amber-50 text-amber-800 dark:bg-amber-950 dark:text-amber-200",
      )}
    >
      {label}
    </span>
  );
}

function NewStudioForm({ onCancel }: { onCancel: () => void }) {
  const [name, setName] = useState("");
  const [config, setConfig] = useState<CtStudioConfig>({
    place: "bed",
    bedstyle: "auto",
    size: "60x80",
    fabric: "sherpa",
    seeds: [1],
    sun_hour: 15,
    jitter: 0,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <NewStudioChoice
      onCancel={onCancel}
      params={
        <div className="flex flex-col gap-3">
          <Labeled label="Tên studio (không trùng)">
            <CtInput
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Vd. Phòng ngủ sáng — giường gỗ"
              aria-label="Tên studio"
            />
          </Labeled>
          <ParamsForm value={config} onChange={setConfig} />
          {error && (
            <p className="text-sm text-red-700 dark:text-red-300">{error}</p>
          )}
          <div className="flex gap-2">
            <CtButton
              variant="accent"
              disabled={busy || !name.trim()}
              onClick={async () => {
                setBusy(true);
                setError(null);
                try {
                  const cfg = {
                    ...config,
                    ...(config.place === "bed" ? {} : { bedstyle: undefined }),
                  };
                  const s = await studioApi.create({
                    name: name.trim(),
                    kind: "room",
                    config: cfg,
                  });
                  await studioApi.build(s.id);
                  window.location.href = `/studios/${s.id}`;
                } catch (e) {
                  setError((e as Error).message);
                  setBusy(false);
                }
              }}
            >
              {busy ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Plus className="h-4 w-4" />
              )}{" "}
              Tạo + dựng cảnh
            </CtButton>
            <CtButton variant="ghost" onClick={onCancel}>
              Huỷ
            </CtButton>
          </div>
        </div>
      }
    />
  );
}

/* ------------------------------------------------------------------ /studios/<id> */

export function StudioView({ studioId }: { studioId: string }) {
  const [detail, setDetail] = useState<CtStudioDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [panelKey, setPanelKey] = useState(0);
  const [open, setOpen] = useState<"" | "upload" | "agent">("");
  const load = useCallback(
    () =>
      studioApi
        .get(studioId)
        .then(setDetail, (e: Error) => setError(e.message)),
    [studioId],
  );
  const reload = useCallback(
    () => void load().then(() => setPanelKey((k) => k + 1)),
    [load],
  );
  useEffect(() => void load(), [load]);

  if (error)
    return (
      <div className="p-6 text-sm text-red-700 dark:text-red-300">{error}</div>
    );
  if (!detail)
    return (
      <Loader2 className="m-6 h-5 w-5 animate-spin text-muted-foreground" />
    );
  const { studio } = detail;
  const script = (studio.source ?? "script") === "script";
  const working =
    !!detail.work &&
    (detail.work.status === "pending" || detail.work.status === "running");
  // Changing a studio a base uses changes that base too: suggest "Nhân bản rồi sửa".
  const baseWarn = detail.bases.length
    ? `Studio đang dùng cho ${detail.bases.map((b) => b.name).join(", ")} — sửa ở đây là các base đó đổi theo. An toàn hơn: «Nhân bản» rồi sửa bản sao.`
    : null;

  return (
    <div className="min-h-screen bg-muted/30">
      <Header
        back="/studios"
        title={`S${studio.code} · ${studio.name}${sourceBadge(studio) && !script ? ` · ${sourceBadge(studio)}` : ""}`}
      />
      <main className="mx-auto flex max-w-7xl flex-col gap-4 px-3 py-4 sm:px-4">
        <div className="flex flex-wrap items-center gap-2">
          <CtButton
            variant="outline"
            onClick={async () => {
              const name = await ctPrompt({
                title: "Đổi tên studio",
                defaultValue: studio.name,
                confirmLabel: "Lưu",
              });
              if (!name?.trim() || name.trim() === studio.name) return;
              try {
                await studioApi.update(studio.id, { name: name.trim() });
                await load();
              } catch (e) {
                setError((e as Error).message);
              }
            }}
          >
            <Pencil className="h-4 w-4" /> Đổi tên
          </CtButton>
          <CtButton
            variant="outline"
            onClick={async () => {
              const copy = await studioApi.duplicate(studio.id);
              await studioApi.build(copy.id);
              window.location.href = `/studios/${copy.id}`;
            }}
          >
            <Copy className="h-4 w-4" /> Nhân bản
          </CtButton>
          {script && (
            <CtButton
              variant="outline"
              disabled={working}
              onClick={async () => {
                await studioApi.build(studio.id);
                reload();
              }}
            >
              <RefreshCw className="h-4 w-4" /> Dựng lại cảnh
            </CtButton>
          )}
          <CtButton
            variant="outline"
            aria-expanded={open === "upload"}
            disabled={working}
            onClick={() => setOpen((o) => (o === "upload" ? "" : "upload"))}
          >
            <FileUp className="h-4 w-4" /> Nạp bản mới
          </CtButton>
          <CtButton
            variant="outline"
            aria-expanded={open === "agent"}
            disabled={working || !studio.blend_url}
            title={studio.blend_url ? undefined : "Chưa có file .blend để sửa"}
            onClick={() => setOpen((o) => (o === "agent" ? "" : "agent"))}
          >
            <Bot className="h-4 w-4" /> Sửa bằng mô tả
          </CtButton>
          {studio.blend_url && (
            <a
              href={studio.blend_url}
              download
              className="inline-flex h-9 items-center gap-2 rounded-md border border-input px-3.5 text-sm hover:bg-accent pointer-coarse:h-10"
            >
              <Download className="h-4 w-4" /> Tải .blend{" "}
              {mb(studio.files_bytes?.blend) &&
                `(${mb(studio.files_bytes?.blend)})`}
            </a>
          )}
          <CtButton
            variant="soft-danger"
            className="ml-auto"
            onClick={async () => {
              const ok = await ctConfirm({
                title: `Xoá S${studio.code} «${studio.name}»?`,
                message: `Mất cả ${detail.shots.length} góc máy; các base đang dùng sẽ bỏ gắn.`,
                confirmLabel: "Xoá",
                tone: "danger",
              });
              if (!ok) return;
              await studioApi.remove(studio.id);
              window.location.href = "/studios";
            }}
          >
            <Trash2 className="h-4 w-4" /> Xoá
          </CtButton>
        </div>

        {detail.work && <WorkCard job={detail.work} onDone={reload} />}
        {open && (
          <Card
            title={
              open === "upload"
                ? "Nạp file .blend thành bản mới"
                : "Sửa bằng mô tả — agent làm bản mới"
            }
            right={
              <CtButton
                size="sm"
                variant="ghost"
                onClick={() => setOpen("")}
                aria-label="Đóng"
              >
                <X className="h-4 w-4" />
              </CtButton>
            }
          >
            {baseWarn && (
              <p className="mb-3 rounded-md border border-amber-600/40 bg-amber-50 p-2 text-xs text-amber-900 dark:bg-amber-950 dark:text-amber-100">
                {baseWarn}
              </p>
            )}
            {open === "upload" ? (
              <UploadForm
                studio={studio}
                onQueued={() => {
                  setOpen("");
                  reload();
                }}
              />
            ) : (
              <AgentForm
                studio={studio}
                onQueued={() => {
                  setOpen("");
                  reload();
                }}
              />
            )}
          </Card>
        )}

        <Card
          title="Cảnh 3D và góc máy"
          hint="Xoay / kéo / cuộn để chọn góc, «Lưu góc» rồi «Dựng khung mẫu»."
        >
          <StudioPanel
            key={panelKey}
            studioId={studio.id}
            products={[]}
            onMockup={() => {}}
          />
        </Card>

        <VersionsCard detail={detail} onChanged={reload} />
        {script && (
          <ParamsCard
            key={`p${studio.updated_at}`}
            detail={detail}
            onSaved={reload}
          />
        )}
        <BasesCard detail={detail} onChange={() => void load()} />
        <ObjectsCard
          key={`o${studio.updated_at}`}
          detail={detail}
          onSaved={() => void load()}
        />
      </main>
    </div>
  );
}

function ParamsCard({
  detail,
  onSaved,
}: {
  detail: CtStudioDetail;
  onSaved: () => void;
}) {
  const { studio } = detail;
  const [config, setConfig] = useState<CtStudioConfig>({
    ...studio.config,
    seeds: [
      studio.config.glb_seed ?? studio.config.seeds?.[0] ?? 1,
      ...(studio.config.seeds ?? []).filter(
        (n) => n !== (studio.config.glb_seed ?? studio.config.seeds?.[0]),
      ),
    ],
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Card
      title="Tham số dựng cảnh"
      hint="Đổi xong bấm «Lưu & dựng lại»; các góc máy giữ nguyên, cần «Dựng khung mẫu» lại."
    >
      <ParamsForm value={config} onChange={setConfig} />
      {error && (
        <p className="mt-2 text-sm text-red-700 dark:text-red-300">{error}</p>
      )}
      <div className="mt-3">
        <CtButton
          variant="accent"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setError(null);
            try {
              const { blanket: _b, glb_seed: _g, ...rest } = config;
              void _b;
              void _g;
              await studioApi.update(studio.id, {
                config: {
                  ...rest,
                  ...(rest.place === "bed" ? {} : { bedstyle: undefined }),
                },
              });
              await studioApi.build(studio.id);
              onSaved();
            } catch (e) {
              setError((e as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Save className="h-4 w-4" />
          )}{" "}
          Lưu & dựng lại
        </CtButton>
      </div>
    </Card>
  );
}

function BasesCard({
  detail,
  onChange,
}: {
  detail: CtStudioDetail;
  onChange: () => void;
}) {
  const [bases, setBases] = useState<Array<{ id: string; name: string }>>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    ctApi.listBaseProducts().then(
      (b) => setBases(b.map((x) => ({ id: x.id, name: x.name }))),
      () => {},
    );
  }, []);
  const linked = detail.bases;
  const change = async (baseId: string, add: boolean) => {
    setError(null);
    try {
      const cur = (await studioApi.list(baseId)).map((s) => s.id);
      await studioApi.setBaseStudios(
        baseId,
        add
          ? [...cur.filter((x) => x !== detail.studio.id), detail.studio.id]
          : cur.filter((x) => x !== detail.studio.id),
      );
      onChange();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const free = bases.filter((b) => !linked.some((l) => l.id === b.id));
  return (
    <Card
      title="Base đang dùng studio này"
      hint="Sản phẩm của base sẽ thấy các góc máy của studio."
    >
      <div className="flex flex-wrap items-center gap-2">
        {linked.map((b) => (
          <span
            key={b.id}
            className="inline-flex items-center gap-1 rounded-full border bg-background py-1 pl-3 pr-1 text-sm"
          >
            {b.name}
            <button
              type="button"
              className="inline-flex h-7 w-7 items-center justify-center rounded-full text-foreground/70 hover:bg-accent hover:text-foreground"
              aria-label={`Bỏ gắn ${b.name}`}
              onClick={() => void change(b.id, false)}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </span>
        ))}
        {linked.length === 0 && (
          <span className="text-sm text-foreground/75">Chưa gắn base nào.</span>
        )}
        {free.length > 0 && (
          <CtSelect<string>
            value="__pick"
            onChange={(id) => id !== "__pick" && void change(id, true)}
            placeholder="+ Gắn vào base…"
            ariaLabel="Gắn vào base"
            options={free.map((b) => ({ value: b.id, label: b.name }))}
          />
        )}
      </div>
      {error && (
        <p className="mt-2 text-sm text-red-700 dark:text-red-300">{error}</p>
      )}
    </Card>
  );
}

const OPS: Array<{ value: CtStudioEdit["op"]; label: string }> = [
  { value: "move", label: "Dời" },
  { value: "rotate", label: "Xoay" },
  { value: "scale", label: "Phóng to/nhỏ" },
  { value: "hide", label: "Ẩn" },
  { value: "material", label: "Đổi màu" },
  { value: "add", label: "Thêm đồ" },
];

type Row = {
  op: CtStudioEdit["op"];
  object: string;
  a: string;
  b: string;
  c: string;
  color: string;
  num: string;
  asset?: string;
};

function toRow(e: CtStudioEdit): Row {
  const base: Row = {
    op: e.op,
    object: "object" in e ? e.object : "",
    a: "0",
    b: "0",
    c: "0",
    color: "#ffffff",
    num: "",
  };
  if (e.op === "add")
    return {
      ...base,
      asset: e.asset,
      a: String(e.at[0]),
      b: String(e.at[1]),
      c: String(e.at[2]),
      num: e.z_deg === undefined ? "" : String(e.z_deg),
    };
  if (e.op === "move") {
    const v = e.by ?? e.to ?? [0, 0, 0];
    return { ...base, a: String(v[0]), b: String(v[1]), c: String(v[2]) };
  }
  if (e.op === "rotate") return { ...base, num: String(e.z_deg) };
  if (e.op === "scale") return { ...base, num: String(e.factor) };
  if (e.op === "material")
    return {
      ...base,
      color: e.color,
      num: e.roughness === undefined ? "" : String(e.roughness),
    };
  return base;
}

function fromRow(r: Row): CtStudioEdit {
  const n = (s: string) => Number(s) || 0;
  if (r.op === "add")
    return {
      op: "add",
      asset: r.asset ?? CT_STUDIO_ASSETS[0].value,
      at: [n(r.a), n(r.b), n(r.c)],
      ...(r.num !== "" ? { z_deg: n(r.num) } : {}),
    };
  switch (r.op) {
    case "move":
      return { op: "move", object: r.object, by: [n(r.a), n(r.b), n(r.c)] };
    case "rotate":
      return { op: "rotate", object: r.object, z_deg: n(r.num) };
    case "scale":
      return { op: "scale", object: r.object, factor: Number(r.num) || 1 };
    case "material":
      return {
        op: "material",
        object: r.object,
        color: r.color,
        ...(r.num !== "" ? { roughness: Number(r.num) } : {}),
      };
    default:
      return { op: "hide", object: r.object };
  }
}

function ObjectsCard({
  detail,
  onSaved,
}: {
  detail: CtStudioDetail;
  onSaved: () => void;
}) {
  const { studio } = detail;
  const objects = studio.objects ?? [];
  const [rows, setRows] = useState<Row[]>(() =>
    (studio.edits ?? []).map(toRow),
  );
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const set = (i: number, patch: Partial<Row>) =>
    setRows((rs) => rs.map((r, k) => (k === i ? { ...r, ...patch } : r)));
  const shown = showAll ? objects : objects.slice(0, 12);
  const f = (v: number[]) => v.map((x) => x.toFixed(2)).join(", ");
  return (
    <Card
      title="Vật thể trong cảnh và chỉnh sửa"
      hint="Danh sách lấy từ lần dựng gần nhất. Chỉnh sửa áp dụng ở lần dựng sau, khi máy dựng hỗ trợ."
    >
      {objects.length === 0 ? (
        <p className="text-sm text-foreground/75">
          Chưa có danh sách vật thể — bấm «Dựng lại cảnh» để máy dựng gửi về.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="text-foreground/70">
              <tr>
                <th className="py-1 pr-3 font-medium">Tên</th>
                <th className="py-1 pr-3 font-medium">Vị trí (m)</th>
                <th className="py-1 font-medium">Kích thước (m)</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((o) => (
                <tr key={o.name} className="border-t">
                  <td className="py-1 pr-3 font-mono">{o.name}</td>
                  <td className="py-1 pr-3 tabular-nums">{f(o.location)}</td>
                  <td className="py-1 tabular-nums">{f(o.size)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {objects.length > 12 && (
            <CtButton
              size="sm"
              variant="ghost"
              className="mt-1"
              onClick={() => setShowAll((v) => !v)}
            >
              {showAll ? "Thu gọn" : `Xem cả ${objects.length} vật thể`}
            </CtButton>
          )}
        </div>
      )}

      <div className="mt-4 flex flex-col gap-2 border-t pt-3">
        <h3 className="text-xs font-semibold">Chỉnh sửa ({rows.length})</h3>
        {rows.map((r, i) => (
          <div
            key={i}
            className="flex flex-wrap items-center gap-1.5 rounded-lg border bg-background p-2"
          >
            {
              <>
                <CtSelect<string>
                  value={r.op}
                  onChange={(v) => set(i, { op: v as Row["op"] })}
                  ariaLabel="Thao tác"
                  options={OPS}
                />
                {r.op === "add" && (
                  <CtSelect<string>
                    value={r.asset ?? CT_STUDIO_ASSETS[0].value}
                    onChange={(v) => set(i, { asset: v })}
                    ariaLabel="Đồ cần thêm"
                    options={CT_STUDIO_ASSETS.map((x) => ({
                      value: x.value,
                      label: x.label,
                    }))}
                  />
                )}
                {r.op === "add" &&
                  (["a", "b", "c"] as const).map((k, j) => (
                    <CtInput
                      key={k}
                      type="number"
                      step={0.05}
                      className="w-20"
                      value={r[k]}
                      onChange={(e) => set(i, { [k]: e.target.value })}
                      aria-label={`Đặt tại ${"xyz"[j]} (m)`}
                      placeholder={"xyz"[j]}
                    />
                  ))}
                {r.op === "add" && (
                  <CtInput
                    type="number"
                    className="w-24"
                    value={r.num}
                    onChange={(e) => set(i, { num: e.target.value })}
                    aria-label="Xoay (độ)"
                    placeholder="xoay °"
                  />
                )}
                {r.op !== "add" && (
                  <CtSelect<string>
                    value={r.object || "__none"}
                    onChange={(v) =>
                      set(i, { object: v === "__none" ? "" : v })
                    }
                    ariaLabel="Vật thể"
                    placeholder="Chọn vật thể"
                    options={[
                      ...(r.object && !objects.some((o) => o.name === r.object)
                        ? [{ value: r.object, label: r.object }]
                        : []),
                      ...objects.map((o) => ({ value: o.name, label: o.name })),
                    ]}
                  />
                )}
                {r.op === "move" &&
                  (["a", "b", "c"] as const).map((k, j) => (
                    <CtInput
                      key={k}
                      type="number"
                      step={0.05}
                      className="w-20"
                      value={r[k]}
                      onChange={(e) => set(i, { [k]: e.target.value })}
                      aria-label={`Dời ${"xyz"[j]} (m)`}
                      placeholder={"xyz"[j]}
                    />
                  ))}
                {r.op === "rotate" && (
                  <CtInput
                    type="number"
                    className="w-24"
                    value={r.num}
                    onChange={(e) => set(i, { num: e.target.value })}
                    aria-label="Xoay (độ)"
                    placeholder="độ"
                  />
                )}
                {r.op === "scale" && (
                  <CtInput
                    type="number"
                    step={0.1}
                    className="w-24"
                    value={r.num}
                    onChange={(e) => set(i, { num: e.target.value })}
                    aria-label="Hệ số"
                    placeholder="×1.2"
                  />
                )}
                {r.op === "material" && (
                  <>
                    <input
                      type="color"
                      value={r.color}
                      onChange={(e) => set(i, { color: e.target.value })}
                      className="h-9 w-12 rounded border"
                      aria-label="Màu"
                    />
                    <CtInput
                      type="number"
                      step={0.1}
                      className="w-24"
                      value={r.num}
                      onChange={(e) => set(i, { num: e.target.value })}
                      aria-label="Độ nhám 0–1"
                      placeholder="nhám 0–1"
                    />
                  </>
                )}
              </>
            }
            <CtButton
              size="icon"
              variant="ghost"
              className="ml-auto"
              aria-label="Bỏ chỉnh sửa này"
              onClick={() => setRows((rs) => rs.filter((_, k) => k !== i))}
            >
              <X className="h-4 w-4" />
            </CtButton>
          </div>
        ))}
        <div className="flex flex-wrap items-center gap-2">
          <CtButton
            size="sm"
            variant="outline"
            onClick={() =>
              setRows((rs) => [
                ...rs,
                {
                  op: "move",
                  object: objects[0]?.name ?? "",
                  a: "0",
                  b: "0",
                  c: "0",
                  color: "#ffffff",
                  num: "",
                },
              ])
            }
          >
            <Plus className="h-3.5 w-3.5" /> Thêm chỉnh sửa
          </CtButton>
          <CtButton
            size="sm"
            variant="confirm"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setMsg(null);
              try {
                await studioApi.setEdits(studio.id, rows.map(fromRow));
                setMsg("Đã lưu. Bấm «Dựng lại cảnh» để áp dụng.");
                onSaved();
              } catch (e) {
                setMsg((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Save className="h-3.5 w-3.5" />
            )}{" "}
            Lưu chỉnh sửa
          </CtButton>
          {msg && <span className="text-xs text-foreground/80">{msg}</span>}
        </div>
      </div>
    </Card>
  );
}
