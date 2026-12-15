/** Studio 3D (migration 045, asked 2026-12-14) — see server/studios.ts. */

export type CtStudioKind = "room" | "prop";

export interface CtStudioConfig {
  /** Where the blanket lies: bed | sofa | rack (studio_room.py --place). */
  place?: string;
  bedstyle?: string;
  /** Blanket size "60x80" | "50x60" | "30x40". */
  size?: string;
  fabric?: string;
  /** Cloth simulation seeds offered for shots. */
  seeds?: number[];
  notes?: string;
  /** The blanket's box in BLENDER coordinates (Z up), from the GLB export — the viewer aims at its centre. */
  blanket?: { center: [number, number, number]; size: [number, number, number] };
  /** Seed the .blend / .glb were made with (the viewer shows that cloth fold). */
  glb_seed?: number;
}

export interface CtStudio {
  id: string;
  user_id: string | null;
  name: string;
  kind: CtStudioKind;
  blend_url: string | null;
  glb_url: string | null;
  config: CtStudioConfig;
  created_at: string;
  updated_at: string;
}

/** A saved camera: Blender metres, Z up. */
export interface CtStudioCamera {
  position: [number, number, number];
  target: [number, number, number];
  /** Focal length in mm (36 mm sensor width). */
  lens: number;
  /** Frame width / height (0.8 = 4:5). */
  aspect: number;
  /** Long side in px of the template render. */
  resolution?: number;
  /** The frame's up (roll), Blender unit vector. Missing on shots saved before 15/12/2026 → lib/studio-camera defaultUp. */
  up?: [number, number, number];
}

export type CtStudioShotStatus = "new" | "pending" | "rendering" | "ready" | "failed";

export interface CtStudioShot {
  id: string;
  studio_id: string;
  user_id: string | null;
  name: string;
  camera: CtStudioCamera;
  seed: number;
  status: CtStudioShotStatus;
  /** The Blender template's files once rendered (image, light, uv urls). */
  template: Record<string, string>;
  error: string | null;
  /** The shot's own GPT relight prompt (migration 048); null = the system default. */
  relight_prompt?: string | null;
  created_at: string;
  updated_at: string;
}

export interface CtStudioDetail {
  studio: CtStudio;
  shots: CtStudioShot[];
  bases: Array<{ id: string; name: string }>;
}

export type CtRenderJobKind = "template" | "apply" | "video" | "scene";
export type CtRenderJobStatus = "pending" | "running" | "done" | "failed" | "cancelled";

/** A Blender job for the render machine (migration 046, server/render-jobs.ts). */
export interface CtRenderJob {
  id: string;
  user_id: string | null;
  kind: CtRenderJobKind;
  status: CtRenderJobStatus;
  studio_id: string | null;
  shot_id: string | null;
  input: Record<string, unknown>;
  result: Record<string, unknown>;
  error: string | null;
  log: string | null;
  attempts: number;
  max_attempts: number;
  worker: string | null;
  lease_until: string | null;
  started_at: string | null;
  finished_at: string | null;
  created_at: string;
  updated_at: string;
}
