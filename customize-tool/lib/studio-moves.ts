/**
 * Studio 3D camera moves by words, not keyframes (plan docs/plan/2026-12-14_studio-3d.md step 6; chúa thượng
 * 2026-12-14: "kéo nút khá khó"). A move = a named kind + a start shot (+ an end shot for "between") + seconds. The
 * same frames feed the web preview (three.js, lib/studio-viewer.ts) and the render machine (video_bl.py), so what
 * is previewed is what Blender films. Blender metres, Z up (lib/studio-camera.ts).
 *
 * Kinds: push_in (đẩy vào), pull_out (lùi ra), pan (lia ngang), orbit (vòng quanh), crane_up / crane_down (nâng /
 * hạ cần máy), truck (đi ngang / trượt máy ngang: máy tịnh tiến sang bên, không xoay — asked 2026-12-16), between (đi từ góc A sang góc B). A sentence ("vòng quanh chăn 90 độ sang trái, 4 giây") is read
 * by parseMoveText — plain keyword rules, no AI call, so it is free and answers the same every time.
 */

import { defaultUp, type Vec3 } from "./studio-camera";

export type MoveKind = "push_in" | "pull_out" | "pan" | "orbit" | "crane_up" | "crane_down" | "truck" | "between";

export interface MoveCam {
  position: Vec3;
  target: Vec3;
  lens: number;
  /** The frame's up (roll); none = Blender's default (lib/studio-camera.ts defaultUp). */
  up?: Vec3;
}

export interface MovePlan {
  kind: MoveKind;
  seconds: number;
  fps: number;
  /** push/pull: share of the distance to the target (0.35 = 35 % closer); pan: degrees the view turns; orbit:
   *  degrees around the target; crane: metres up/down; truck: metres sideways. Sign = direction (pan/orbit/truck: + = to the left). */
  amount: number;
  /** Smooth start and stop (ease in-out) — on by default. */
  ease: boolean;
}

export const MOVE_KINDS: Array<{ kind: MoveKind; label: string; amount: number; unit: string; needsEnd?: boolean }> = [
  { kind: "push_in", label: "Đẩy vào", amount: 0.35, unit: "phần quãng tới chăn" },
  { kind: "pull_out", label: "Lùi ra", amount: 0.35, unit: "phần quãng tới chăn" },
  { kind: "pan", label: "Lia ngang", amount: 20, unit: "độ" },
  { kind: "orbit", label: "Vòng quanh", amount: 45, unit: "độ" },
  { kind: "crane_up", label: "Nâng cần máy", amount: 0.6, unit: "m" },
  { kind: "crane_down", label: "Hạ cần máy", amount: 0.4, unit: "m" },
  { kind: "truck", label: "Đi ngang (trượt máy)", amount: 0.5, unit: "m (+ trái, − phải)" },
  { kind: "between", label: "Đi từ góc này sang góc kia", amount: 0, unit: "", needsEnd: true },
];

export const MOVE_FPS = [24, 30] as const;
export const MOVE_MAX_SECONDS = 12;

const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const lerp = (a: Vec3, b: Vec3, k: number): Vec3 => add(a, mul(sub(b, a), k));
const rotZ = (v: Vec3, rad: number): Vec3 => [v[0] * Math.cos(rad) - v[1] * Math.sin(rad), v[0] * Math.sin(rad) + v[1] * Math.cos(rad), v[2]];
/** up made square to the view from p to t again, keeping its side (unit). */
const reUp = (u: Vec3, p: Vec3, t: Vec3): Vec3 => {
  const f = sub(t, p);
  const fl = Math.hypot(...f) || 1;
  const fn = mul(f, 1 / fl);
  const d = u[0] * fn[0] + u[1] * fn[1] + u[2] * fn[2];
  const r = sub(u, mul(fn, d));
  const rl = Math.hypot(...r);
  return rl > 1e-6 ? mul(r, 1 / rl) : defaultUp(p, t);
};
const smooth = (k: number) => k * k * (3 - 2 * k);
const r4 = (v: number) => Math.round(v * 10000) / 10000;
const r4v = (v: Vec3): Vec3 => [r4(v[0]), r4(v[1]), r4(v[2])];

/** The camera at k ∈ [0, 1] of the move. */
export function moveAt(plan: MovePlan, from: MoveCam, to: MoveCam | null, k0: number): MoveCam {
  const k = plan.ease ? smooth(Math.min(1, Math.max(0, k0))) : Math.min(1, Math.max(0, k0));
  const { position: p, target: t, lens } = from;
  const up = from.up;
  switch (plan.kind) {
    case "push_in":
    case "pull_out": {
      const s = (plan.kind === "push_in" ? 1 : -1) * Math.abs(plan.amount) * k;
      return { position: lerp(p, t, s), target: t, lens, up };
    }
    case "pan": {
      // The camera stays; the point it looks at swings round it (+ = to the left, seen from above: counter-clockwise).
      const d = sub(t, p);
      const a = (plan.amount * Math.PI * k) / 180;
      return { position: p, target: add(p, rotZ(d, a)), lens, up: up && rotZ(up, a) };
    }
    case "orbit": {
      const d = sub(p, t);
      const a = (plan.amount * Math.PI * k) / 180;
      return { position: add(t, rotZ(d, a)), target: t, lens, up: up && rotZ(up, a) };
    }
    case "crane_up":
    case "crane_down": {
      const dz = (plan.kind === "crane_up" ? 1 : -1) * Math.abs(plan.amount) * k;
      // The camera rises/sinks and keeps looking at the blanket.
      // The view tilts as it rises: the up is re-made from the new direction unless the shot had none.
      const np = add(p, [0, 0, dz]);
      return { position: np, target: t, lens, up: up && reUp(up, np, t) };
    }
    case "truck": {
      // The camera and the point it looks at slide together along the frame's horizontal (no turn): + = to the left.
      const f = sub(t, p);
      const left: Vec3 = [-f[1], f[0], 0];
      const l = Math.hypot(left[0], left[1]) || 1;
      const d = mul(left, (plan.amount * k) / l);
      return { position: add(p, d), target: add(t, d), lens, up };
    }
    case "between": {
      const end = to ?? from;
      const np = lerp(p, end.position, k);
      const nt = lerp(t, end.target, k);
      const u = up || end.up ? lerp(up ?? defaultUp(p, t), end.up ?? defaultUp(end.position, end.target), k) : undefined;
      return { position: np, target: nt, lens: lens + (end.lens - lens) * k, up: u && reUp(u, np, nt) };
    }
  }
}

/** One camera per frame, frame 1 … seconds·fps (both ends included). */
export function moveFrames(plan: MovePlan, from: MoveCam, to: MoveCam | null): MoveCam[] {
  const n = Math.max(2, Math.round(plan.seconds * plan.fps));
  return Array.from({ length: n }, (_, i) => {
    const c = moveAt(plan, from, to, i / (n - 1));
    return { position: r4v(c.position), target: r4v(c.target), lens: Math.round(c.lens * 100) / 100, ...(c.up ? { up: r4v(c.up) } : {}) };
  });
}

export function clampPlan(p: Partial<MovePlan> & { kind: MoveKind }): MovePlan {
  const def = MOVE_KINDS.find((m) => m.kind === p.kind)!;
  const seconds = Math.min(MOVE_MAX_SECONDS, Math.max(1, Number(p.seconds) || 4));
  const fps = MOVE_FPS.includes(Number(p.fps) as 24 | 30) ? Number(p.fps) : 24;
  let amount = Number.isFinite(Number(p.amount)) && p.amount !== undefined ? Number(p.amount) : def.amount;
  if (p.kind === "push_in" || p.kind === "pull_out") amount = Math.min(0.8, Math.max(0.02, Math.abs(amount)));
  if (p.kind === "pan") amount = Math.min(90, Math.max(-90, amount));
  if (p.kind === "orbit") amount = Math.min(360, Math.max(-360, amount));
  if (p.kind === "crane_up" || p.kind === "crane_down") amount = Math.min(2, Math.max(0.05, Math.abs(amount)));
  if (p.kind === "truck") amount = Math.min(3, Math.max(-3, amount));
  return { kind: p.kind, seconds, fps, amount, ease: p.ease !== false };
}

const strip = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d");

/**
 * A sentence → a plan. Understands (Vietnamese, accents optional; a few English words too):
 *   kind:    đẩy vào / tiến lại / zoom in / push · lùi ra / kéo ra / pull · lia / quét / pan · vòng quanh / xoay quanh /
 *            orbit · nâng / lên cao / crane up · hạ / xuống thấp · đi ngang / trượt (máy) ngang / dolly ngang / truck
 *            ("từ phải sang trái" = + trái) · "từ góc … sang góc …" / "đi tới" (between, needs to_shot)
 *   numbers: "5 giây"/"5s" · "90 độ" · "0.5 m" / "50 cm" · "30 %" · "60fps"/"30 hình" · "sang trái" / "sang phải"
 * Unknown → null (the caller says what words it knows).
 */
export function parseMoveText(text: string, hasEnd: boolean): (Partial<MovePlan> & { kind: MoveKind }) | null {
  const t = strip(text);
  let kind: MoveKind | null = null;
  if (/vong quanh|xoay quanh|quay quanh|orbit|luon quanh|di quanh/.test(t)) kind = "orbit";
  else if (/di ngang|truot (may )?ngang|truot may|truot sang|dolly ngang|\btruck\b|tinh tien ngang|di sang ben|di sang (trai|phai)/.test(t)) kind = "truck";
  else if (/\blia\b|\bquet\b|\bpan\b|lia ngang/.test(t)) kind = "pan";
  else if (/nang|len cao|crane up|boc len|cao dan/.test(t)) kind = "crane_up";
  else if (/\bha\b|ha can|xuong thap|crane down|ha xuong/.test(t)) kind = "crane_down";
  else if (/lui ra|keo ra|lui lai|pull|zoom out|xa dan|ra xa/.test(t)) kind = "pull_out";
  else if (/day vao|tien lai|tien vao|zoom in|push|lai gan|can dan|di vao|tien toi/.test(t)) kind = "push_in";
  else if (hasEnd && /(sang|toi|den) goc|tu goc|di tu|chuyen/.test(t)) kind = "between";
  if (!kind) return hasEnd ? { kind: "between" } : null;
  const plan: Partial<MovePlan> & { kind: MoveKind } = { kind };
  const sec = /(\d+(?:[.,]\d+)?)\s*(giay|s\b|sec)/.exec(t);
  if (sec) plan.seconds = Number(sec[1].replace(",", "."));
  const fps = /(\d+)\s*(fps|hinh)/.exec(t);
  if (fps) plan.fps = Number(fps[1]);
  const deg = /(\d+(?:[.,]\d+)?)\s*(do|°|deg)/.exec(t);
  const cm = /(\d+(?:[.,]\d+)?)\s*cm\b/.exec(t);
  const m = /(\d+(?:[.,]\d+)?)\s*m\b/.exec(t);
  const pct = /(\d+(?:[.,]\d+)?)\s*(%|phan tram)/.exec(t);
  const right = /sang phai|ve phai|ben phai|to the right|\bright\b/.test(t);
  if ((kind === "pan" || kind === "orbit") && deg) plan.amount = Number(deg[1].replace(",", "."));
  if ((kind === "pan" || kind === "orbit") && right) plan.amount = -Math.abs(plan.amount ?? MOVE_KINDS.find((x) => x.kind === kind)!.amount);
  if ((kind === "crane_up" || kind === "crane_down") && (cm || m)) plan.amount = cm ? Number(cm[1].replace(",", ".")) / 100 : Number(m![1].replace(",", "."));
  if (kind === "truck") {
    const dist = cm ? Number(cm[1].replace(",", ".")) / 100 : m ? Number(m[1].replace(",", ".")) : MOVE_KINDS.find((x) => x.kind === "truck")!.amount;
    // "từ phải sang trái" / "sang trái" = + (left); "từ trái sang phải" / "sang phải" = − (right).
    plan.amount = right || /tu trai/.test(t) ? -Math.abs(dist) : Math.abs(dist);
  }
  if ((kind === "push_in" || kind === "pull_out") && pct) plan.amount = Number(pct[1].replace(",", ".")) / 100;
  if (/deu|khong em|tuyen tinh|linear/.test(t)) plan.ease = false;
  return plan;
}
