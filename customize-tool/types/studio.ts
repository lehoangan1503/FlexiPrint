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
  /** Sun hour 9–17 (studio_room.py --sun-hour; 15 default): moves the sunlight patch. */
  sun_hour?: number;
  /** Small random shifts like a real studio (--jitter, 0 = none, default 0 on the web). */
  jitter?: number;
}

/** One object of the built scene, as Blender saw it (export_glb.py → migration 050). Blender metres, Z up. */
export interface CtStudioObject {
  name: string;
  type: string;
  location: [number, number, number];
  /** Bounding box size (dimensions). */
  size: [number, number, number];
  /** Parent object name, when it has one. */
  parent?: string;
}

/**
 * A deep edit applied by studio_room.py --edits-json after the room is built (migration 050). `object` = a name from
 * CtStudio.objects. Contract: server/studios.ts EDIT_OPS.
 */
export type CtStudioEdit =
  | { op: "move"; object: string; to?: [number, number, number]; by?: [number, number, number] }
  | { op: "rotate"; object: string; z_deg: number }
  | { op: "scale"; object: string; factor: number }
  | { op: "hide"; object: string }
  | { op: "material"; object: string; color: string; roughness?: number }
  | { op: "add"; asset: string; name?: string; at: [number, number, number]; z_deg?: number; scale?: number };

/** Props studio_room.py can add (op "add"; blender_mockup assets/ph/mod/, docs/standard/edits-json.md there, 15/12/2026). */
export const CT_STUDIO_ASSETS = [
  { value: "ClassicNightstand_01", label: "Tủ đầu giường cổ điển" },
  { value: "ceramic_vase_01", label: "Bình gốm" },
  { value: "potted_plant_01", label: "Chậu cây" },
  { value: "throw_pillows_01", label: "Gối trang trí" },
  { value: "wicker_basket_02", label: "Giỏ mây" },
] as const;

export interface CtStudio {
  id: string;
  user_id: string | null;
  name: string;
  kind: CtStudioKind;
  blend_url: string | null;
  glb_url: string | null;
  config: CtStudioConfig;
  /** Short handle "S<code>" (migration 050) — what people and agents say. */
  code: number;
  /** The scene's objects at the last build (migration 050). */
  objects: CtStudioObject[];
  /** Deep edits applied after the room is built (migration 050). */
  edits: CtStudioEdit[];
  /** Sizes of the last build's files: { blend?, glb? } bytes. */
  files_bytes: { blend?: number; glb?: number };
  /** The current version's n (migration 051; 0 = nothing built yet). */
  version: number;
  /** How the current .blend was made: script (studio_room.py from config) | upload | agent. */
  source: CtStudioSource;
  /** The print face in an uploaded / agent .blend (default blanket / front). */
  print_object: string;
  print_material: string;
  created_at: string;
  updated_at: string;
}

export type CtStudioSource = "script" | "upload" | "agent";

/** Claude · Opus (default), Claude · Fable, ChatGPT · Sol, ChatGPT · Astra, Devin · SWE-2 — the studio agent's model. */
export const CT_STUDIO_AGENT_MODELS = [
  { value: "opus", label: "Claude · Opus" },
  { value: "fable", label: "Claude · Fable" },
  { value: "sol", label: "ChatGPT · Sol" },
  { value: "astra", label: "ChatGPT · Astra" },
  { value: "swe-2", label: "Devin · SWE-2" },
] as const;
export type CtStudioAgentModel = (typeof CT_STUDIO_AGENT_MODELS)[number]["value"];

/** One version of a studio (migration 051): a build, an upload or an agent run. */
/** One part of a studio version (the agent's out\\subject.blend / scene.blend). */
export interface CtStudioPart {
  objects?: number | null;
  mb?: number | null;
  cloth?: boolean | null;
  plain?: boolean | null;
  url?: string | null;
}

export interface CtStudioVersion {
  id: string;
  studio_id: string;
  n: number;
  source: CtStudioSource;
  note: string | null;
  user_id: string | null;
  blend_url: string | null;
  glb_url: string | null;
  files_bytes: { blend?: number; glb?: number };
  objects: CtStudioObject[];
  blanket: { center: [number, number, number]; size: [number, number, number] } | null;
  /** Agent runs: { preview, summary, log (url), model, description, mode, target, scene, parts, unchanged, scene_from, subject_from }. */
  meta: {
    preview?: string;
    summary?: string;
    log?: string;
    model?: string;
    description?: string;
    mode?: string;
    /** subject | scene | both | compose (contract «Chủ thể và bối cảnh», 2026-12-16). */
    target?: string;
    /** Short words for the scene the agent built. */
    scene?: string | null;
    parts?: { subject?: CtStudioPart; scene?: CtStudioPart } | null;
    /** The part that had to stay the same: measured unchanged (true) or not. */
    unchanged?: { scene?: boolean; subject?: boolean } | null;
    scene_from?: { id: string; name: string } | null;
    subject_from?: { id: string; name: string } | null;
  };
  created_at: string;
}

/** A studio in the "Studio 3D" list: + its shots (count, a thumbnail) and the bases using it. */
export interface CtStudioSummary extends CtStudio {
  shots: number;
  ready_shots: number;
  thumb: string | null;
  bases: Array<{ id: string; name: string }>;
  /** The open / last scene build: pending | running | done | failed. */
  build: { status: string; error: string | null; at: string } | null;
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
  /** "Cận chất liệu": a very close shot — Blender makes the fleece grain bigger so the fabric reads (studio_room.py, camera named "table2…"). */
  macro?: boolean;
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
  /** Template files per studio version {"<n>": files} (migration 051) — going back to a version reuses its render. */
  renders?: Record<string, Record<string, string>>;
  /** The shot's own GPT relight prompt (migration 048); null = the system default. */
  relight_prompt?: string | null;
  created_at: string;
  updated_at: string;
}

export interface CtStudioDetail {
  studio: CtStudio;
  shots: CtStudioShot[];
  bases: Array<{ id: string; name: string }>;
  /** Every version, newest first (migration 051). */
  versions?: CtStudioVersion[];
  /** The open / last import or agent job of the studio (progress + log tail on the page). */
  work?: CtRenderJob | null;
}

export type CtRenderJobKind = "template" | "apply" | "video" | "montage" | "scene" | "import" | "design_studio";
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
