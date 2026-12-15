/**
 * Studio 3D camera — one place for the web viewer (three.js, glTF: +Y up) ↔ Blender (+Z up) conversion, so what the
 * viewer shows is what the render machine frames (plan docs/plan/2026-12-14_studio-3d.md step 3–4).
 *
 *   glTF / three (x, y, z) = Blender (x, z, −y)        Blender (x, y, z) = three (x, −z, y)
 *
 * Lens: Blender's camera has a 36 mm sensor fitted to the LONGER side of the frame (sensor_fit AUTO, the default that
 * studio_room.py keeps). three's PerspectiveCamera.fov is the VERTICAL angle, so:
 *   portrait / square (aspect ≤ 1): vertical side is the longer → vfov = 2·atan(18 / lens)
 *   landscape (aspect > 1):        horizontal is the longer   → vfov = 2·atan(18 / (lens · aspect))
 * Both cameras look from position to target with world-up and no roll (Blender: to_track_quat("-Z", "Y")).
 */

export type Vec3 = [number, number, number];

export const SENSOR_MM = 36;

export function threeToBlender([x, y, z]: Vec3): Vec3 {
  return [x, -z, y];
}

export function blenderToThree([x, y, z]: Vec3): Vec3 {
  return [x, z, -y];
}

/** three's vertical fov in degrees for a Blender lens (mm) and frame aspect (width / height). */
export function lensToVfov(lens: number, aspect: number): number {
  const half = SENSOR_MM / 2 / (aspect > 1 ? lens * aspect : lens);
  return (2 * Math.atan(half) * 180) / Math.PI;
}

/** The Blender lens (mm) giving that vertical fov at that aspect. */
export function vfovToLens(vfovDeg: number, aspect: number): number {
  const t = Math.tan((vfovDeg * Math.PI) / 360);
  return SENSOR_MM / 2 / t / (aspect > 1 ? aspect : 1);
}

export const STUDIO_ASPECTS: Array<{ label: string; value: number }> = [
  { label: "4:5 dọc", value: 0.8 },
  { label: "1:1 vuông", value: 1 },
  { label: "2:3 dọc", value: 2 / 3 },
  { label: "3:2 ngang", value: 1.5 },
  { label: "16:9 ngang", value: 16 / 9 },
];

/**
 * The frame's "up" (roll), Blender numbers. A shot saved without one is filmed the way Blender's to_track_quat("-Z",
 * "Y") does it: world Z projected on the picture plane, and straight down / up → +Y. That guess is what turned
 * "Góc 5" (looking straight down, pillows at the top in the viewer) upside down on 15/12/2026 — so shots now carry
 * the viewer's own up, and the render machine uses it.
 */
export function defaultUp(position: Vec3, target: Vec3): Vec3 {
  const f = norm(sub(target, position));
  if (Math.abs(f[2]) > 0.9999) return [0, 1, 0];
  return norm(sub([0, 0, 1], scale(f, f[2])));
}

/** The up turned by deg degrees around the viewing direction (+ = the picture turns clockwise). */
export function rollUp(position: Vec3, target: Vec3, up: Vec3 | undefined, deg: number): Vec3 {
  const f = norm(sub(target, position));
  const u = up ?? defaultUp(position, target);
  const a = (-deg * Math.PI) / 180;
  // Rodrigues around f (u ⟂ f).
  const r = add(scale(u, Math.cos(a)), scale(cross(f, u), Math.sin(a)));
  return roundVec(norm(r));
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: Vec3): Vec3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

const round = (v: number) => Math.round(v * 10000) / 10000;
export const roundVec = (v: Vec3): Vec3 => [round(v[0]), round(v[1]), round(v[2])];
