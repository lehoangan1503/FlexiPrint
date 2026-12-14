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
  created_at: string;
  updated_at: string;
}

export interface CtStudioDetail {
  studio: CtStudio;
  shots: CtStudioShot[];
  bases: Array<{ id: string; name: string }>;
}
