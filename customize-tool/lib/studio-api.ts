/** Browser client for Studio 3D (server/studios.ts, server/render-jobs.ts). */

import { CT_CONFIG } from "../config";
import type { MoveCam, MoveKind, MovePlan } from "./studio-moves";

export type MoveBody = { from_shot: string; to_shot?: string; kind?: MoveKind; text?: string; seconds?: number; fps?: number; amount?: number };
import type { CtRenderJob, CtStudio, CtStudioCamera, CtStudioConfig, CtStudioDetail, CtStudioEdit, CtStudioKind, CtStudioShot, CtStudioSummary, CtStudioVersion } from "../types/studio";

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${CT_CONFIG.apiBase}/${path}`, init);
  if (res.status === 204) return undefined as T;
  const body = (await res.json().catch(() => ({ error: `HTTP ${res.status}` }))) as T & { error?: string };
  if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
  return body;
}

export type ShotWithStudio = CtStudioShot & { studio: Pick<CtStudio, "id" | "name" | "kind" | "config"> | null };
/** relight_prompt = the base's fabric prompt (or the general one); fabric = its label, null = general. */
export type ProductShots = { base_product_id: string | null; base: ShotWithStudio[]; pinned: ShotWithStudio[]; relight_prompt?: string; fabric?: string | null };

const json = (method: string, body: unknown): RequestInit => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

export const studioApi = {
  list: (baseId?: string) => call<{ studios: CtStudio[] }>(`studios${baseId ? `?base=${baseId}` : ""}`).then((r) => r.studios),
  get: (id: string) => call<CtStudioDetail>(`studios/${id}`),
  summaries: () => call<{ studios: CtStudioSummary[] }>("studios?full=1").then((r) => r.studios),
  find: (q: string) => call<CtStudioDetail>(`studios/find?q=${encodeURIComponent(q)}`),
  update: (id: string, body: { name?: string; config?: CtStudioConfig }) => call<{ studio: CtStudio }>(`studios/${id}`, json("PATCH", body)).then((r) => r.studio),
  remove: (id: string) => call<void>(`studios/${id}`, { method: "DELETE" }),
  duplicate: (id: string, name?: string) => call<{ studio: CtStudio }>(`studios/${id}/duplicate`, json("POST", { name })).then((r) => r.studio),
  setEdits: (id: string, edits: CtStudioEdit[]) => call<{ studio: CtStudio }>(`studios/${id}/edits`, json("PUT", { edits })).then((r) => r.studio),
  create: (body: { name: string; kind?: CtStudioKind; config?: CtStudioConfig }) => call<{ studio: CtStudio }>("studios", json("POST", body)).then((r) => r.studio),
  build: (id: string) => call<{ job: CtRenderJob }>(`studios/${id}/build`, json("POST", {})).then((r) => r.job),
  setBaseStudios: (baseId: string, ids: string[]) => call<{ studios: CtStudio[] }>(`base-products/${baseId}/studios`, json("PUT", { studio_ids: ids })).then((r) => r.studios),
  saveShot: (studioId: string, body: { name: string; camera: CtStudioCamera; seed?: number }) =>
    call<{ shot: CtStudioShot }>(`studios/${studioId}/shots`, json("POST", body)).then((r) => r.shot),
  updateShot: (studioId: string, shotId: string, body: { name?: string; camera?: CtStudioCamera }) =>
    call<{ shot: CtStudioShot }>(`studios/${studioId}/shots/${shotId}`, json("PATCH", body)).then((r) => r.shot),
  deleteShot: (studioId: string, shotId: string) => call<void>(`studios/${studioId}/shots/${shotId}`, { method: "DELETE" }),
  mockup: (studioId: string, shotId: string, body: { product_id?: string; design_data?: string; relight: boolean; trial?: boolean; prompt?: string }) =>
    call<{ job: CtRenderJob }>(`studios/${studioId}/shots/${shotId}/mockup`, json("POST", body)).then((r) => r.job),
  planMove: (studioId: string, body: MoveBody) => call<{ plan: MovePlan; label: string; aspect: number; frames: MoveCam[] }>(`studios/${studioId}/moves/plan`, json("POST", body)),
  renderMove: (studioId: string, body: MoveBody & { product_id?: string; resolution?: number; quality?: "fast" | "depth" }) =>
    call<{ job: CtRenderJob }>(`studios/${studioId}/moves/render`, json("POST", body)).then((r) => r.job),
  job: (id: string) => call<{ job: CtRenderJob }>(`render-jobs/${id}`).then((r) => r.job),
  productJobs: (productId: string) => call<{ jobs: CtRenderJob[] }>(`render-jobs?product=${productId}`).then((r) => r.jobs),
  relightAgain: (jobId: string, prompt?: string) => call<{ ok: true; prompt: string }>(`render-jobs/${jobId}/relight`, json("POST", { prompt })),
  repaste: (jobId: string, mode: "ai" | "paste" = "ai") => call<{ ok: true; mode: "ai" | "paste"; relight_url: string; old_url: string | null; mockups_updated: string[] }>(`render-jobs/${jobId}/repaste`, json("POST", { mode })),
  adopt: (jobId: string, pick: "blender" | "relight") => call<{ asset?: import("../types").CtAsset; already?: boolean }>(`render-jobs/${jobId}/adopt`, json("POST", { pick })),
  dismiss: (jobId: string) => call<{ ok: true }>(`render-jobs/${jobId}/dismiss`, json("POST", {})),
  setShotPrompt: (studioId: string, shotId: string, relight_prompt: string) =>
    call<{ shot: CtStudioShot }>(`studios/${studioId}/shots/${shotId}`, json("PATCH", { relight_prompt })).then((r) => r.shot),
  duplicateShot: (studioId: string, shotId: string, name?: string) => call<{ shot: CtStudioShot }>(`studios/${studioId}/shots/${shotId}/duplicate`, json("POST", { name })).then((r) => r.shot),
  readyShots: () => call<{ shots: ShotWithStudio[] }>("studio-shots").then((r) => r.shots),
  productShots: (productId: string) => call<ProductShots>(`products/${productId}/shots`),
  setProductShots: (productId: string, ids: string[]) => call<ProductShots>(`products/${productId}/shots`, json("PUT", { shot_ids: ids })),
  jobs: (shotId: string) => call<{ jobs: CtRenderJob[] }>(`render-jobs?shot=${shotId}`).then((r) => r.jobs),
  versions: (id: string) => call<{ versions: CtStudioVersion[] }>(`studios/${id}/versions`).then((r) => r.versions),
  restore: (id: string, n: number) => call<{ studio: CtStudio }>(`studios/${id}/versions/${n}/restore`, json("POST", {})).then((r) => r.studio),
  upload: (form: FormData) => call<{ studio: CtStudio; job: CtRenderJob }>("studios/upload", { method: "POST", body: form }),
  design: (body: { description: string; model?: string; name?: string; scene_from?: string; subject_from?: string }) => call<{ studio: CtStudio; job: CtRenderJob }>("studios/design", json("POST", body)),
  redesign: (id: string, body: { description: string; model?: string; target?: "subject" | "scene" | "both" }) => call<{ job: CtRenderJob }>(`studios/${id}/redesign`, json("POST", body)).then((r) => r.job),
  montage: (body: { scenes: Array<{ studio_id: string; shot: string; kind?: string; text?: string; seconds?: number }>; product_id?: string; xfade?: number }) =>
    call<{ job: CtRenderJob; scenes: string[]; seconds: number }>("studios/videos/montage", json("POST", body)),
  quickMockups: (body: { product: string; shots: string[]; relight?: boolean; video?: boolean; trial?: boolean }) =>
    call<{ product: { id: string; name: string }; jobs: Array<{ shot: string; studio: string; job_id: string }>; missing: string[]; video: unknown }>("studios/quick-mockups", json("POST", body)),
  renderShot: (studioId: string, shotId: string) => call<{ job: CtRenderJob }>(`studios/${studioId}/shots/${shotId}/render`, json("POST", {})).then((r) => r.job),
};
