#!/usr/bin/env node
/**
 * Studio 3D render worker (plan docs/plan/2026-12-14_studio-3d.md step 2) — runs on the render machine (next-pc-02,
 * RTX 3060, Blender 5.3). It PULLS jobs from FlexiPrint (server/render-jobs.ts): no open port, no R2 keys here.
 *
 *   loop: GPU free? → POST render-worker/claim → run Blender → upload files → done | fail
 *
 * One GPU, two queues: the 3d-tool worker (C:\render-worker, serve.mjs on :8080) renders on the same card. This
 * worker yields to it: before each claim it asks that worker's GET /health and waits while it says busy. It also
 * holds a lock file (GPU_LOCK) while Blender runs, which any other GPU job on the machine can honour.
 *
 * Job kinds handled now: video (a camera move, video_bl.py + ffmpeg, EEVEE), template (a shot's Blender template), apply (a design laid on a template, ap_design_bl.py), scene (the studio's .blend + light .glb for the web
 * viewer: studio_room.py --save-blend, then export_glb.py beside this file). Others are left in the queue.
 *
 * Config (env, or worker.env next to this file — KEY=VALUE lines):
 *   FLEXI_URL            https://flexi2.next.lc
 *   CT_RENDER_WORKER_TOKEN  same as the app's
 *   BLENDER              C:\tools\blender\blender.exe
 *   SCRIPTS_DIR          folder with studio_room.py (+ its assets/ beside, as in blender_mockup)
 *   WORK_DIR             scratch, default <here>\work
 *   WORKER_NAME          default the host name
 *   OTHER_HEALTH_URL     http://127.0.0.1:8080/health  (the 3d-tool worker; empty = do not check)
 *   GPU_LOCK             C:\render-locks\gpu.lock
 *   POLL_MS              15000 (idle) · JOB_TIMEOUT_MIN 40 · SAMPLES 128
 *   ONCE=1               claim at most one job, then exit (tests)
 */

import { spawn } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { mkdir, readFile, rm, writeFile, open, unlink } from "node:fs/promises";
import { hostname } from "node:os";
import { dirname, join, basename } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const envFile = join(HERE, "worker.env");
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}

const E = process.env;
const API = `${(E.FLEXI_URL ?? "https://flexi2.next.lc").replace(/\/$/, "")}/api/customize-tool/render-worker`;
const TOKEN = E.CT_RENDER_WORKER_TOKEN ?? "";
const BLENDER = E.BLENDER ?? "C:\\tools\\blender\\blender.exe";
const SCRIPTS = E.SCRIPTS_DIR ?? join(HERE, "scripts");
const WORK = E.WORK_DIR ?? join(HERE, "work");
const NAME = E.WORKER_NAME ?? `${hostname()}-studio`;
const OTHER = E.OTHER_HEALTH_URL ?? "http://127.0.0.1:8080/health";
const LOCK = E.GPU_LOCK ?? "C:\\render-locks\\gpu.lock";
const POLL = Number(E.POLL_MS ?? 15000);
const TIMEOUT = Number(E.JOB_TIMEOUT_MIN ?? 40) * 60_000;
const SAMPLES = Number(E.SAMPLES ?? 128);
const FFMPEG = E.FFMPEG ?? "C:\\tools\\ffmpeg\\bin\\ffmpeg.exe";
const LEASE = 300;

const log = (...a) => console.log(new Date().toISOString(), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(path, body) {
  const res = await fetch(`${API}/${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${TOKEN}`, ...(body instanceof FormData ? {} : { "content-type": "application/json" }) },
    body: body instanceof FormData ? body : JSON.stringify(body ?? {}),
  });
  if (res.status === 204) return null;
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status} ${json.error ?? ""}`);
  return json;
}

/** The 3d-tool worker on the same card: true while it renders. Unreachable = free. */
async function otherBusy() {
  if (!OTHER) return false;
  try {
    const res = await fetch(OTHER, { signal: AbortSignal.timeout(3000) });
    const j = await res.json().catch(() => ({}));
    return j.busy === true;
  } catch {
    return false;
  }
}

async function takeLock() {
  await mkdir(dirname(LOCK), { recursive: true });
  try {
    const fh = await open(LOCK, "wx");
    await fh.writeFile(JSON.stringify({ owner: NAME, pid: process.pid, at: new Date().toISOString() }));
    await fh.close();
    return true;
  } catch {
    // A lock older than the job ceiling is a leftover of a crash.
    try {
      const st = JSON.parse(await readFile(LOCK, "utf8"));
      if (Date.now() - Date.parse(st.at) > TIMEOUT + 60_000) {
        await unlink(LOCK);
        return takeLock();
      }
    } catch {
      /* unreadable: leave it */
    }
    return false;
  }
}

const dropLock = () => unlink(LOCK).catch(() => {});

/** Run Blender; resolves with its log tail, rejects on exit ≠ 0. `stop()` kills it. */
function blender(args, onLine) {
  let child;
  const tail = [];
  const done = new Promise((resolve, reject) => {
    child = spawn(BLENDER, ["-b", "--factory-startup", ...args], { windowsHide: true });
    const take = (buf) => {
      for (const line of String(buf).split(/\r?\n/)) {
        if (!line) continue;
        tail.push(line);
        if (tail.length > 200) tail.shift();
        onLine?.(line);
      }
    };
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve(tail.join("\n")) : reject(Object.assign(new Error(`Blender thoát mã ${code}`), { log: tail.join("\n") }))));
  });
  return { done, stop: () => child?.kill() };
}

async function upload(jobId, path, name) {
  const form = new FormData();
  form.set("worker", NAME);
  form.set("name", name);
  const type = name.endsWith(".png") ? "image/png" : name.endsWith(".mp4") ? "video/mp4" : name.endsWith(".glb") ? "model/gltf-binary" : "application/octet-stream";
  form.set("file", new Blob([await readFile(path)], { type }), name);
  return (await api(`jobs/${jobId}/files`, form)).url;
}

/**
 * kind "template": studio_room.py --template with the saved camera (--cam-json, cam name "shot").
 * Out: <dir>/t_shot.png (full picture, print face white) · t_shot_light.png · t_shot_uv.png.
 */
/**
 * Sun hour, jitter and deep edits of a studio (migration 050). --edits-json is passed only once blender_mockup's
 * studio_room.py knows it (contract: server/studios.ts EDIT_OPS); before that the edits are kept but not applied.
 */
let editsSupport = null;
async function roomExtras(studio, dir) {
  const c = studio?.config ?? {};
  const out = ["--sun-hour", String(c.sun_hour ?? 15), "--jitter", String(c.jitter ?? 0)];
  if (Array.isArray(studio?.edits) && studio.edits.length) {
    if (editsSupport === null) {
      try { editsSupport = readFileSync(join(SCRIPTS, "studio_room.py"), "utf8").includes("--edits-json"); } catch { editsSupport = false; }
    }
    if (editsSupport) {
      const f = join(dir, "edits.json");
      await writeFile(f, JSON.stringify(studio.edits));
      out.push("--edits-json", f);
    } else console.log(`[worker] studio_room.py chưa có --edits-json: bỏ qua ${studio.edits.length} chỉnh sửa`);
  }
  return out;
}

async function runTemplate(job, dir, setStop) {
  const { studio, shot } = job.input;
  const c = studio.config ?? {};
  const cam = shot.camera;
  const camFile = join(dir, "camera.json");
  // studio_room.py names its files after the camera; "table2" in the name = bigger fleece grain (very close shot).
  const camName = cam.macro ? "table2_shot" : "shot";
  await writeFile(camFile, JSON.stringify({ name: camName, position: cam.position, target: cam.target, lens: cam.lens, aspect: cam.aspect, ...(cam.up ? { up: cam.up } : {}) }));
  // The template's print face is plain white; studio_room.py still wants a picture for it.
  const white = join(SCRIPTS, "..", "assets", "white.png");
  const args = [
    "-P", join(SCRIPTS, "studio_room.py"), "--",
    "--place", c.place ?? "bed",
    "--size", c.size ?? "60x80",
    "--fabric", c.fabric ?? "sherpa",
    "--bedstyle", c.bedstyle ?? "auto",
    "--seed", String(shot.seed ?? 1),
    "--cam-json", camFile,
    "--res", String(cam.resolution ?? 1200),
    "--samples", String(SAMPLES),
    ...(await roomExtras(studio, dir)),
    "--template",
    "--print", white,
    "--out", join(dir, "t.png"),
  ];
  const run = blender(args);
  setStop(run.stop);
  const tail = await run.done;
  const files = {};
  for (const [key, file] of [["image", `t_${camName}.png`], ["light", `t_${camName}_light.png`], ["uv", `t_${camName}_uv.png`]]) {
    const p = join(dir, file);
    if (!existsSync(p)) throw Object.assign(new Error(`Blender không ra file ${file}`), { log: tail });
    files[key] = await upload(job.id, p, file);
  }
  return { result: { files }, log: tail };
}

async function download(url, path) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Tải ${url}: HTTP ${res.status}`);
  await writeFile(path, Buffer.from(await res.arrayBuffer()));
}

/**
 * kind "apply": a design laid on a shot's template — blender_mockup's ap_design_bl.py (no path tracing, ~0.6 s;
 * design × template light, AgX as the studio). input: { template: {image, light, uv}, design: url, name }.
 * Out: files.image. The print face for the relight paste-back is the template's uv map (blue = 1), read by the server.
 */
async function runApply(job, dir, setStop) {
  const { template, design } = job.input;
  if (!template?.image || !template?.light || !template?.uv || !design) throw new Error("Job apply thiếu template hoặc design");
  const tpl = join(dir, "t.png");
  await download(template.image, tpl);
  await download(template.light, join(dir, "t_light.png"));
  await download(template.uv, join(dir, "t_uv.png"));
  const des = join(dir, "design.png");
  await download(design, des);
  const out = join(dir, "out");
  const run = blender(["-P", join(SCRIPTS, "ap_design_bl.py"), "--", tpl, out, des]);
  setStop(run.stop);
  const tail = await run.done;
  const pic = join(out, "design__t.png");
  if (!existsSync(pic)) throw Object.assign(new Error("Blender không ra ảnh dán design"), { log: tail });
  return { result: { files: { image: await upload(job.id, pic, "apply.png") } }, log: tail.slice(-3000) };
}

/**
 * kind "video": a camera move (server/studio-videos.ts) filmed with EEVEE on the studio's .blend — video_bl.py beside
 * this file renders one PNG per frame, ffmpeg joins an H.264 mp4. input: { studio: {blend_url}, frames, fps (plan.fps),
 * aspect, resolution, engine, samples, design? }. Out: files.video (+ files.poster, the middle frame).
 */
async function runVideo(job, dir, setStop) {
  const inp = job.input;
  if (!inp?.studio?.blend_url || !Array.isArray(inp.frames) || inp.frames.length < 2) throw new Error("Job video thiếu .blend hoặc khung hình");
  const blend = join(dir, "studio.blend");
  await download(inp.studio.blend_url, blend);
  const spec = join(dir, "moves.json");
  const fps = Number(inp.plan?.fps ?? 24);
  await writeFile(spec, JSON.stringify({ fps, aspect: inp.aspect ?? 0.8, resolution: inp.resolution ?? 960, engine: inp.engine ?? "EEVEE", samples: inp.samples ?? 32, frames: inp.frames }));
  const args = [blend, "-P", join(HERE, "video_bl.py"), "--", spec, join(dir, "fr"), "--assets", join(SCRIPTS, "..", "assets")];
  if (inp.design) {
    await download(inp.design, join(dir, "design.png"));
    args.push("--design", join(dir, "design.png"));
  }
  let lastBeat = 0;
  const run = blender(args, (line) => {
    if (line.startsWith("VIDEO_FRAME") && Date.now() - lastBeat > 20_000) {
      lastBeat = Date.now();
      api(`jobs/${job.id}/beat`, { worker: NAME, lease_seconds: LEASE, log: line }).catch(() => {});
    }
  });
  setStop(run.stop);
  const tail = await run.done;
  const mp4 = join(dir, "video.mp4");
  const ff = spawn(FFMPEG, ["-y", "-loglevel", "error", "-framerate", String(fps), "-i", join(dir, "fr", "f_%04d.png"), "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "18", "-movflags", "+faststart", mp4], { windowsHide: true });
  let ffErr = "";
  ff.stderr.on("data", (b) => (ffErr += b));
  const code = await new Promise((r) => ff.on("close", r));
  if (code !== 0 || !existsSync(mp4)) throw Object.assign(new Error(`ffmpeg lỗi: ${ffErr.slice(-400)}`), { log: tail });
  const mid = String(Math.ceil(inp.frames.length / 2)).padStart(4, "0");
  const files = { video: await upload(job.id, mp4, "video.mp4"), poster: await upload(job.id, join(dir, "fr", `f_${mid}.png`), "poster.png") };
  const timing = tail.split("\n").find((l) => l.startsWith("VIDEO_DONE")) ?? "";
  return { result: { files, frames: inp.frames.length, fps, render: timing }, log: tail.slice(-3000) };
}

/** kind "scene": the studio's .blend (cloth frozen) + the light .glb for the web viewer + the blanket's box. */
async function runScene(job, dir, setStop) {
  const c = job.input.studio.config ?? {};
  const blend = join(dir, "studio.blend");
  const white = join(SCRIPTS, "..", "assets", "white.png");
  const a = blender([
    "-P", join(SCRIPTS, "studio_room.py"), "--",
    "--place", c.place ?? "bed", "--size", c.size ?? "60x80", "--fabric", c.fabric ?? "sherpa", "--bedstyle", c.bedstyle ?? "auto",
    "--seed", String(job.input.seed ?? 1), ...(await roomExtras(job.input.studio, dir)), "--print", white, "--out", join(dir, "t.png"), "--save-blend", blend,
  ]);
  setStop(a.stop);
  const tail1 = await a.done;
  if (!existsSync(blend)) throw Object.assign(new Error("Blender không ra file .blend"), { log: tail1 });
  const glb = join(dir, "studio.glb");
  let info = null;
  const b = blender([blend, "-P", join(HERE, "export_glb.py"), "--", glb, "--tex", "512"].filter(Boolean), (line) => {
    if (line.startsWith("STUDIO_JSON ")) info = JSON.parse(line.slice(12));
  });
  setStop(b.stop);
  const tail2 = await b.done;
  if (!existsSync(glb)) throw Object.assign(new Error("Blender không ra file .glb"), { log: tail2 });
  const files = { blend: await upload(job.id, blend, "studio.blend"), glb: await upload(job.id, glb, "studio.glb") };
  let blendBytes = null;
  try { blendBytes = statSync(blend).size; } catch {}
  return { result: { files, blanket: info?.blanket ?? null, glb_bytes: info?.glb_bytes ?? null, blend_bytes: blendBytes, objects: info?.objects ?? null }, log: `${tail1.slice(-3000)}\n---\n${tail2.slice(-3000)}` };
}

async function work(job) {
  const dir = join(WORK, job.id);
  await mkdir(dir, { recursive: true });
  let stop = () => {};
  let cancelled = false;
  const beat = setInterval(async () => {
    try {
      const r = await api(`jobs/${job.id}/beat`, { worker: NAME, lease_seconds: LEASE });
      if (r?.cancelled) {
        cancelled = true;
        log("job", job.id, "bị huỷ — dừng Blender");
        stop();
      }
    } catch (e) {
      log("beat lỗi", e.message);
    }
  }, 60_000);
  const killer = setTimeout(() => stop(), TIMEOUT);
  try {
    const runner = { template: runTemplate, scene: runScene, apply: runApply, video: runVideo }[job.kind];
    if (!runner) throw new Error(`Worker chưa làm kind ${job.kind}`);
    const out = await runner(job, dir, (f) => (stop = f));
    if (cancelled) return;
    await api(`jobs/${job.id}/done`, { worker: NAME, result: out.result, log: out.log });
    log("xong", job.id);
  } catch (e) {
    if (cancelled) return;
    log("hỏng", job.id, e.message);
    await api(`jobs/${job.id}/fail`, { worker: NAME, error: e.message, log: e.log ?? "", retry: false }).catch((x) => log("báo hỏng lỗi", x.message));
  } finally {
    clearInterval(beat);
    clearTimeout(killer);
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

async function main() {
  if (!TOKEN) throw new Error("Thiếu CT_RENDER_WORKER_TOKEN");
  if (!existsSync(BLENDER)) throw new Error(`Không thấy Blender: ${BLENDER}`);
  if (!existsSync(join(SCRIPTS, "studio_room.py"))) throw new Error(`Không thấy studio_room.py trong ${SCRIPTS}`);
  log("worker", NAME, "→", API);
  for (;;) {
    let job = null;
    if (await otherBusy()) {
      await sleep(POLL);
      continue;
    }
    if (!(await takeLock())) {
      await sleep(POLL);
      continue;
    }
    try {
      job = (await api("claim", { worker: NAME, kinds: ["template", "scene", "apply", "video"], lease_seconds: LEASE }))?.job ?? null;
      if (job) {
        log("nhận", job.id, job.kind, basename(job.input?.shot?.name ?? ""));
        await work(job);
      }
    } catch (e) {
      log("lỗi vòng", e.message);
    } finally {
      await dropLock();
    }
    if (E.ONCE === "1") return;
    if (!job) await sleep(POLL);
  }
}

main().catch((e) => {
  log("dừng:", e.message);
  process.exit(1);
});
