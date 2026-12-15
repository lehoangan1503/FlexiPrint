"use client";

/**
 * Studio 3D — versions, uploaded .blend files and the studio agent (migration 051, asked 2026-12-15: "Làm nền nạp file +
 * phiên bản trước, rồi agent trên next-pc-02"). Used by studios-page.tsx:
 *   NewStudioChoice  the "Studio mới" form: 1 «Mô tả để agent dựng» · 2 «Phòng mẫu có sẵn» (the parameter form) · 3 «Nạp file .blend»
 *   UploadForm       a .blend → new studio / next version (+ print face object / material)
 *   AgentForm        description + model (opus | fable | sol | astra | swe-2) + name — any product: the description says
 *                    what product, what size, where, what light (asked 2026-12-16: no fixed room / blanket fields)
 *   WorkCard         the open / last import or agent job: "agent đang dựng… n phút" + log tail, summary + preview
 *   VersionsCard     every version (n, source, who, when, note), «Quay về bản này»
 * Same API as the MCP tools upload_studio_blend, design_studio, redesign_studio, list_studio_versions, restore_studio_version.
 */

import { useEffect, useState } from "react";
import {
  Bot,
  FileUp,
  History,
  Loader2,
  RotateCcw,
  Sparkles,
  Upload,
} from "lucide-react";
import {
  CT_STUDIO_AGENT_MODELS,
  type CtRenderJob,
  type CtStudio,
  type CtStudioDetail,
  type CtStudioPart,
  type CtStudioSource,
  type CtStudioVersion,
} from "../../types/studio";
import { studioApi } from "../../lib/studio-api";
import { CtButton, CtInput, CtLightbox, CtSelect, CtTextarea, cx } from "../ui";
import { ctConfirm } from "../dialogs";

export const SOURCE_LABEL: Record<CtStudioSource, string> = {
  script: "dựng từ tham số",
  upload: "nạp tay",
  agent: "agent dựng",
};
const MODELS = CT_STUDIO_AGENT_MODELS.map((m) => ({
  value: m.value as string,
  label: m.label + (m.value === "opus" ? " (mặc định)" : ""),
}));

function Field({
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

/** The studio's label for agent / uploaded versions: «agent dựng · bản 3». */
export function sourceBadge(
  studio: Pick<CtStudio, "source" | "version">,
): string | null {
  if (!studio.version) return null;
  return `${SOURCE_LABEL[studio.source ?? "script"]} · bản ${studio.version}`;
}

/* ------------------------------------------------------------------ new studio: three ways */

type Way = "agent" | "params" | "upload";

export function NewStudioChoice({
  params,
  onCancel,
}: {
  params: React.ReactNode;
  onCancel: () => void;
}) {
  const [way, setWay] = useState<Way>("agent");
  const ways: Array<{
    v: Way;
    title: string;
    hint: string;
    icon: React.ReactNode;
  }> = [
    {
      v: "agent",
      title: "Mô tả để agent dựng",
      hint: "Viết sản phẩm và cảnh muốn có, AI dựng trong Blender (thường 7–10 phút, tối đa 45).",
      icon: <Bot className="h-4 w-4" />,
    },
    {
      v: "params",
      title: "Phòng mẫu có sẵn",
      hint: "Chọn chỗ đặt chăn, cỡ, chất vải — máy dựng 1–2 phút.",
      icon: <Sparkles className="h-4 w-4" />,
    },
    {
      v: "upload",
      title: "Nạp file .blend",
      hint: "Đã có cảnh dựng sẵn trong Blender.",
      icon: <FileUp className="h-4 w-4" />,
    },
  ];
  return (
    <section className="rounded-xl border bg-card p-4 shadow-sm">
      <h2 className="mb-3 text-sm font-semibold">
        Tạo studio mới — chọn 1 trong 3 cách
      </h2>
      <div
        role="radiogroup"
        aria-label="Cách tạo studio"
        className="mb-4 grid grid-cols-1 gap-2 sm:grid-cols-3"
      >
        {ways.map((w) => (
          <button
            key={w.v}
            type="button"
            role="radio"
            aria-checked={way === w.v}
            onClick={() => setWay(w.v)}
            className={cx(
              "flex flex-col gap-1 rounded-lg border-2 p-3 text-left transition",
              way === w.v
                ? "border-sky-600 bg-sky-50 dark:border-sky-400 dark:bg-sky-950"
                : "border-border hover:bg-accent/50",
            )}
          >
            <span className="flex items-center gap-2 text-sm font-semibold">
              {w.icon} {w.title}
            </span>
            <span className="text-xs text-foreground/80">{w.hint}</span>
          </button>
        ))}
      </div>
      {way === "agent" && <AgentForm onCancel={onCancel} />}
      {way === "params" && params}
      {way === "upload" && <UploadForm onCancel={onCancel} />}
    </section>
  );
}

/** Description → design_studio (new) or redesign_studio (studio given). */
export function AgentForm({
  studio,
  onCancel,
  onQueued,
}: {
  studio?: CtStudio;
  onCancel?: () => void;
  onQueued?: () => void;
}) {
  const [description, setDescription] = useState("");
  const [model, setModel] = useState("opus");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // New: both | subject (new product in a kept scene) | scene (new scene round a kept product) | compose (A × B).
  const [way, setWay] = useState<"both" | "subject" | "scene" | "compose">("both");
  const [target, setTarget] = useState<"subject" | "scene" | "both">("both");
  const [sceneFrom, setSceneFrom] = useState("");
  const [subjectFrom, setSubjectFrom] = useState("");
  const [others, setOthers] = useState<Array<{ value: string; label: string }>>([]);
  useEffect(() => {
    if (studio) return;
    studioApi
      .list()
      .then((l) => setOthers(l.filter((x) => x.blend_url).map((x) => ({ value: x.id, label: x.name }))))
      .catch(() => {});
  }, [studio]);
  const needScene = way === "subject" || way === "compose";
  const needSubject = way === "scene" || way === "compose";
  const minLen = way === "compose" ? 0 : 10;
  const ready = description.trim().length >= minLen && (!needScene || sceneFrom) && (!needSubject || subjectFrom);
  const pickStudio = (label: string, value: string, set: (v: string) => void) => (
    <Field label={label}>
      <CtSelect<string>
        value={value}
        onChange={set}
        ariaLabel={label}
        options={[{ value: "", label: "— chọn studio —" }, ...others]}
      />
    </Field>
  );
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={studio ? "Sửa phần nào" : "Cách tạo"}>
        {(studio
          ? ([["subject", "Sửa chủ thể"], ["scene", "Sửa bối cảnh"], ["both", "Sửa tự do"]] as const)
          : ([["both", "Tạo cả hai"], ["subject", "Chủ thể mới"], ["scene", "Bối cảnh mới"], ["compose", "Ghép"]] as const)
        ).map(([k, label]) => {
          const on = studio ? target === k : way === k;
          return (
            <button
              key={k}
              type="button"
              role="radio"
              aria-checked={on}
              onClick={() => (studio ? setTarget(k as "subject" | "scene" | "both") : setWay(k as typeof way))}
              className={cx(
                "rounded-full border px-3 py-1 text-sm font-medium",
                on ? "border-sky-600 bg-sky-600 text-white" : "bg-card text-foreground hover:bg-muted",
              )}
            >
              {label}
            </button>
          );
        })}
      </div>
      <p className="text-xs text-foreground/80">
        {studio
          ? target === "subject"
            ? "Chỉ đổi sản phẩm (chủ thể); phòng, ánh sáng, góc máy giữ nguyên."
            : target === "scene"
              ? "Chỉ đổi bối cảnh; sản phẩm giữ nguyên."
              : "Đổi gì cũng được."
          : way === "both"
            ? "Agent dựng cả sản phẩm lẫn bối cảnh từ mô tả."
            : way === "subject"
              ? "Giữ bối cảnh của một studio có sẵn, agent dựng sản phẩm mới vào đó."
              : way === "scene"
                ? "Giữ sản phẩm của một studio có sẵn, agent dựng bối cảnh mới quanh nó."
                : "Lấy sản phẩm của studio A đặt vào bối cảnh của studio B, thành studio mới."}
      </p>
      {!studio && (needSubject || needScene) && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {needSubject && pickStudio("Lấy chủ thể (sản phẩm) của studio", subjectFrom, setSubjectFrom)}
          {needScene && pickStudio("Lấy bối cảnh của studio", sceneFrom, setSceneFrom)}
        </div>
      )}
      <Field
        label={
          studio
            ? "Muốn sửa gì"
            : way === "subject"
              ? "Mô tả sản phẩm mới"
              : way === "scene"
                ? "Mô tả bối cảnh mới (vd «trải trên sàn», «treo thẳng lên tường»)"
                : way === "compose"
                  ? "Cách đặt (để trống = đặt tự nhiên)"
                  : "Mô tả sản phẩm và cảnh muốn dựng"
        }
      >
        <CtTextarea
          rows={4}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder={
            studio
              ? "Vd. Đổi ghế sang màu xanh rêu, thêm đèn bàn bên trái, nắng dịu hơn"
              : "Nêu: sản phẩm gì (có hình in ở đâu), cỡ bao nhiêu, đặt ở đâu trong cảnh, ánh sáng thế nào. Vd. Gối tựa vuông 45 cm có hình in mặt trước, đặt trên ghế bành vải xám cạnh cửa sổ, nắng sáng dịu"
          }
          aria-label={studio ? "Muốn sửa gì" : "Mô tả cảnh"}
        />
      </Field>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Model AI">
          <CtSelect<string>
            value={model}
            onChange={setModel}
            ariaLabel="Model AI"
            options={MODELS}
          />
        </Field>
        {!studio && (
          <>
            <Field label="Tên studio (để trống = tự đặt)">
              <CtInput
                value={name}
                onChange={(e) => setName(e.target.value)}
                aria-label="Tên studio"
              />
            </Field>
          </>
        )}
      </div>
      <p className="text-xs text-foreground/75">
        Agent chỉ dựng cảnh Blender, chạy một lần (thường 7–10 phút, tối đa 45), xong thành{" "}
        {studio ? "bản mới của studio này" : "bản 1 của studio mới"} kèm các góc
        máy gợi ý.
      </p>
      {error && (
        <p className="text-sm text-red-700 dark:text-red-300">{error}</p>
      )}
      <div className="flex flex-wrap gap-2">
        <CtButton
          variant="accent"
          disabled={busy || !ready}
          onClick={async () => {
            setBusy(true);
            setError(null);
            try {
              if (studio) {
                await studioApi.redesign(studio.id, {
                  description: description.trim(),
                  model,
                  target,
                });
                setDescription("");
                onQueued?.();
              } else {
                const r = await studioApi.design({
                  description: description.trim(),
                  model,
                  name: name.trim() || undefined,
                  scene_from: needScene ? sceneFrom : undefined,
                  subject_from: needSubject ? subjectFrom : undefined,
                });
                window.location.href = `/studios/${r.studio.id}`;
              }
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
            <Bot className="h-4 w-4" />
          )}{" "}
          {studio ? "Gửi agent sửa" : "Gửi agent dựng"}
        </CtButton>
        {onCancel && (
          <CtButton variant="ghost" onClick={onCancel}>
            Huỷ
          </CtButton>
        )}
      </div>
    </div>
  );
}

/** A .blend → a new studio, or the next version of `studio`. */
export function UploadForm({
  studio,
  onCancel,
  onQueued,
}: {
  studio?: CtStudio;
  onCancel?: () => void;
  onQueued?: () => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState("");
  const [obj, setObj] = useState(studio?.print_object ?? "blanket");
  const [mat, setMat] = useState(studio?.print_material ?? "front");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="File .blend (≤ 400 MB)">
          <input
            type="file"
            accept=".blend"
            onChange={(e) => {
              const f = e.target.files?.[0] ?? null;
              setFile(f);
              if (f && !name) setName(f.name.replace(/\.blend$/i, ""));
            }}
            className="h-10 rounded-md border border-input bg-background px-2 py-1.5 text-sm file:mr-2 file:rounded file:border-0 file:bg-muted file:px-2 file:py-1 file:text-foreground"
            aria-label="File .blend"
          />
        </Field>
        {studio ? (
          <Field label="Ghi chú bản này">
            <CtInput
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Vd. thêm rèm cửa, đổi đèn"
              aria-label="Ghi chú"
            />
          </Field>
        ) : (
          <Field label="Tên studio (không trùng)">
            <CtInput
              value={name}
              onChange={(e) => setName(e.target.value)}
              aria-label="Tên studio"
            />
          </Field>
        )}
        <Field label="Vật thể mặt in (tên trong Blender)">
          <CtInput
            value={obj}
            onChange={(e) => setObj(e.target.value)}
            aria-label="Vật thể mặt in"
          />
        </Field>
        <Field label="Vật liệu mặt in">
          <CtInput
            value={mat}
            onChange={(e) => setMat(e.target.value)}
            aria-label="Vật liệu mặt in"
          />
        </Field>
      </div>
      <p className="text-xs text-foreground/75">
        Nạp xong máy dựng tự xuất bản xem 3D + danh sách vật thể (vài phút). Bản
        cũ vẫn giữ, quay về được.
      </p>
      {error && (
        <p className="text-sm text-red-700 dark:text-red-300">{error}</p>
      )}
      <div className="flex flex-wrap gap-2">
        <CtButton
          variant="accent"
          disabled={busy || !file || (!studio && !name.trim())}
          onClick={async () => {
            if (!file) return;
            setBusy(true);
            setError(null);
            try {
              const f = new FormData();
              f.set("file", file);
              f.set("print_object", obj.trim() || "blanket");
              f.set("print_material", mat.trim() || "front");
              if (studio) {
                f.set("studio_id", studio.id);
                if (note.trim()) f.set("note", note.trim());
              } else f.set("name", name.trim());
              const r = await studioApi.upload(f);
              if (studio) {
                setFile(null);
                onQueued?.();
              } else window.location.href = `/studios/${r.studio.id}`;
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
            <Upload className="h-4 w-4" />
          )}{" "}
          {busy
            ? "Đang tải lên…"
            : studio
              ? "Nạp thành bản mới"
              : "Nạp + tạo studio"}
        </CtButton>
        {onCancel && (
          <CtButton variant="ghost" onClick={onCancel}>
            Huỷ
          </CtButton>
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ the open / last job */

const KIND_LABEL: Record<string, string> = {
  design_studio: "Agent",
  import: "Nạp file",
  scene: "Dựng cảnh",
};

export function WorkCard({
  job,
  onDone,
}: {
  job: CtRenderJob;
  onDone: () => void;
}) {
  const open = job.status === "pending" || job.status === "running";
  const [now, setNow] = useState(() => Date.now());
  const [cur, setCur] = useState(job);
  useEffect(() => setCur(job), [job]);
  useEffect(() => {
    if (!open) return;
    const t = setInterval(async () => {
      setNow(Date.now());
      const j = await studioApi.job(job.id).catch(() => null);
      if (!j) return;
      setCur(j);
      if (j.status !== "pending" && j.status !== "running") onDone();
    }, 10000);
    return () => clearInterval(t);
  }, [open, job.id, onDone]);
  if (job.kind === "scene" && !open) return null;
  const mins = cur.started_at
    ? Math.max(0, Math.floor((now - Date.parse(cur.started_at)) / 60000))
    : 0;
  const what = KIND_LABEL[cur.kind] ?? cur.kind;
  const model = CT_STUDIO_AGENT_MODELS.find(
    (m) => m.value === (cur.input as { model?: string }).model,
  )?.label;
  const state =
    cur.status === "pending"
      ? "đang chờ máy dựng rảnh"
      : cur.status === "running"
        ? cur.kind === "design_studio"
          ? `agent đang dựng… ${mins} phút`
          : `đang làm… ${mins} phút`
        : cur.status === "done"
          ? "xong"
          : cur.status === "failed"
            ? "hỏng"
            : "đã huỷ";
  const tail = (cur.log ?? "")
    .split(/\r?\n/)
    .filter(Boolean)
    .slice(-12)
    .join("\n");
  return (
    <section
      className={cx(
        "rounded-xl border-2 bg-card p-4 shadow-sm",
        open
          ? "border-sky-600 dark:border-sky-400"
          : cur.status === "failed"
            ? "border-red-600/60"
            : "border-border",
      )}
    >
      <div className="mb-2 flex flex-wrap items-center gap-2 text-sm">
        {open ? (
          <Loader2 className="h-4 w-4 animate-spin text-sky-600 dark:text-sky-400" />
        ) : (
          <Bot className="h-4 w-4" />
        )}
        <span className="font-semibold">
          {what}
          {model ? ` · ${model}` : ""}: {state}
        </span>
        {open && (
          <CtButton
            size="sm"
            variant="soft-danger"
            className="ml-auto"
            onClick={async () => {
              if (
                !(await ctConfirm({
                  title: "Dừng việc này?",
                  message: "Máy dựng bỏ việc ở lần báo kế tiếp (≤ 1 phút).",
                  confirmLabel: "Dừng",
                  tone: "danger",
                }))
              )
                return;
              await fetch(`/api/customize-tool/render-jobs/${cur.id}/cancel`, {
                method: "POST",
              });
              onDone();
            }}
          >
            Dừng
          </CtButton>
        )}
      </div>
      {cur.kind === "design_studio" && (
        <p className="mb-2 text-xs text-foreground/80">
          Yêu cầu:{" "}
          {String((cur.input as { description?: string }).description ?? "")}
        </p>
      )}
      {cur.error && (
        <p className="mb-2 text-sm text-red-700 dark:text-red-300">
          {cur.error}
        </p>
      )}
      {tail && (
        <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-md bg-muted p-2 text-[11px] leading-4 text-foreground">
          {tail}
        </pre>
      )}
    </section>
  );
}

/* ------------------------------------------------------------------ versions */

const mbOf = (p?: CtStudioPart) =>
  [p?.objects != null ? `${p.objects} vật` : "", p?.mb != null ? `${Number(p.mb).toFixed(1)} MB` : ""].filter(Boolean).join(", ");

/** Subject / scene parts of an agent version + whether the kept part stayed the same. */
function PartsLine({ meta }: { meta: CtStudioVersion["meta"] }) {
  const p = meta?.parts;
  const u = meta?.unchanged;
  if (!p && !u) return null;
  const kept: Array<[string, boolean | undefined]> = [
    ["bối cảnh", u?.scene],
    ["chủ thể", u?.subject],
  ];
  return (
    <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs">
      {(["subject", "scene"] as const).map((k) =>
        p?.[k] ? (
          <span key={k} className="text-foreground/85">
            {k === "subject" ? "Chủ thể" : "Bối cảnh"}: {mbOf(p[k]) || "—"}
            {p[k]!.url && (
              <>
                {" · "}
                <a href={p[k]!.url!} download className="text-sky-700 underline dark:text-sky-300">
                  tải {k}.blend
                </a>
              </>
            )}
          </span>
        ) : null,
      )}
      {kept.map(([label, ok]) =>
        ok === undefined || ok === null ? null : ok ? (
          <span key={label} className="font-medium text-emerald-700 dark:text-emerald-300">
            {label} giữ nguyên ✓
          </span>
        ) : (
          <span key={label} className="font-medium text-red-700 dark:text-red-300">
            {label} bị đổi — lỗi
          </span>
        ),
      )}
    </div>
  );
}

export function VersionsCard({
  detail,
  onChanged,
}: {
  detail: CtStudioDetail;
  onChanged: () => void;
}) {
  const { studio } = detail;
  const versions = detail.versions ?? [];
  const [busy, setBusy] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoom] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  if (!versions.length) return null;
  const list = showAll ? versions : versions.slice(0, 5);
  return (
    <section className="rounded-xl border bg-card p-4 shadow-sm">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <History className="h-4 w-4" />
        <h2 className="text-sm font-semibold">Phiên bản ({versions.length})</h2>
        <span className="text-xs text-foreground/70">
          mỗi lần dựng / nạp / agent là một bản; bản cũ giữ nguyên, quay về được
        </span>
      </div>
      {error && (
        <p className="mb-2 text-sm text-red-700 dark:text-red-300">{error}</p>
      )}
      <ul className="flex flex-col divide-y">
        {list.map((v) => {
          const cur = v.n === studio.version;
          return (
            <li key={v.id} className="flex flex-wrap items-start gap-3 py-2.5">
              {v.meta?.preview && (
                <button
                  type="button"
                  onClick={() => setZoom(v.meta.preview!)}
                  className="h-14 w-14 shrink-0 overflow-hidden rounded-md border bg-muted"
                  aria-label={`Xem ảnh bản ${v.n}`}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element -- R2 picture */}
                  <img
                    src={v.meta.preview}
                    alt={`Bản ${v.n}`}
                    className="h-full w-full object-cover"
                  />
                </button>
              )}
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5 text-sm">
                  <span className="font-semibold">Bản {v.n}</span>
                  <span
                    className={cx(
                      "rounded-full px-2 py-0.5 text-[11px] font-semibold",
                      v.source === "agent"
                        ? "bg-violet-100 text-violet-900 dark:bg-violet-950 dark:text-violet-100"
                        : v.source === "upload"
                          ? "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-100"
                          : "bg-muted text-foreground",
                    )}
                  >
                    {SOURCE_LABEL[v.source]}
                  </span>
                  {cur && (
                    <span className="rounded-full bg-sky-600 px-2 py-0.5 text-[11px] font-semibold text-white">
                      đang dùng
                    </span>
                  )}
                  <span className="text-xs text-foreground/70">
                    {new Date(v.created_at).toLocaleString("vi-VN", {
                      hour: "2-digit",
                      minute: "2-digit",
                      day: "2-digit",
                      month: "2-digit",
                      year: "numeric",
                    })}
                  </span>
                </div>
                {v.note && (
                  <p className="mt-0.5 text-xs text-foreground/85">{v.note}</p>
                )}
                {v.meta?.summary && (
                  <p className="mt-0.5 text-xs text-foreground/80">
                    Agent: {v.meta.summary}
                  </p>
                )}
                <PartsLine meta={v.meta} />
                <div className="mt-1 flex flex-wrap gap-3 text-xs">
                  {v.blend_url && (
                    <a
                      href={v.blend_url}
                      download
                      className="text-sky-700 underline dark:text-sky-300"
                    >
                      Tải .blend
                      {v.files_bytes?.blend
                        ? ` (${(v.files_bytes.blend / 1048576).toFixed(1)} MB)`
                        : ""}
                    </a>
                  )}
                  {v.meta?.log && (
                    <a
                      href={v.meta.log}
                      target="_blank"
                      rel="noreferrer"
                      className="text-sky-700 underline dark:text-sky-300"
                    >
                      Nhật ký agent
                    </a>
                  )}
                </div>
              </div>
              {!cur && (
                <CtButton
                  size="sm"
                  variant="outline"
                  disabled={busy !== null}
                  onClick={async () => {
                    const msg = detail.bases.length
                      ? `Studio đang dùng cho ${detail.bases.map((b) => b.name).join(", ")} — đổi bản là các base đó đổi theo. Muốn an toàn thì «Nhân bản» trước rồi sửa bản sao.`
                      : "Góc máy nào đã dựng khung mẫu ở bản đó thì dùng lại, còn lại phải dựng lại.";
                    if (
                      !(await ctConfirm({
                        title: `Quay về bản ${v.n}?`,
                        message: msg,
                        confirmLabel: "Quay về",
                      }))
                    )
                      return;
                    setBusy(v.n);
                    setError(null);
                    try {
                      await studioApi.restore(studio.id, v.n);
                      onChanged();
                    } catch (e) {
                      setError((e as Error).message);
                    } finally {
                      setBusy(null);
                    }
                  }}
                >
                  {busy === v.n ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RotateCcw className="h-3.5 w-3.5" />
                  )}{" "}
                  Quay về bản này
                </CtButton>
              )}
            </li>
          );
        })}
      </ul>
      {versions.length > 5 && (
        <CtButton
          size="sm"
          variant="ghost"
          onClick={() => setShowAll((x) => !x)}
        >
          {showAll ? "Thu gọn" : `Xem cả ${versions.length} bản`}
        </CtButton>
      )}
      <CtLightbox
        images={zoom ? [{ url: zoom }] : []}
        index={zoom ? 0 : null}
        onIndex={(i) => i === null && setZoom(null)}
      />
    </section>
  );
}
