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
 *   STUDIO_AGENT         C:\studio-agent\run.cmd   the studio agent (blender_mockup, docs/standard/studio-agent.md there)
 *   AGENT_TIMEOUT_MIN    45
 *
 * Migration 051: studios whose .blend was uploaded or built by the agent (input.studio.source upload | agent) are worked
 * on the .blend itself by blender_mockup's scripts/studio_tpl.py (template + edits); "script" studios keep
 * studio_room.py. Kinds import (an uploaded .blend → web .glb + objects) and design_studio (run the agent) end as a
 * new studio version on the server.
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
const AGENT = E.STUDIO_AGENT ?? "C:\\studio-agent\\run.cmd";
const AGENT_TIMEOUT = Number(E.AGENT_TIMEOUT_MIN ?? 45) * 60_000;
// The agent runs as the Windows user «studioagent», which may only read/write C:\studio-agent\jobs → the jobdir lives there.
const AGENT_JOBS = E.STUDIO_AGENT_JOBS ?? join(dirname(AGENT), "jobs");
// run.cmd busy with another job → back to the queue (no attempt spent) and no design_studio claims for a while.
let agentBusyUntil = 0;
const AGENT_TASK = E.STUDIO_AGENT_TASK ?? "studio-agent-run";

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
      if (Date.now() - Date.parse(st.at) > Math.max(TIMEOUT, AGENT_TIMEOUT + 10 * 60_000) + 60_000) {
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
  if ((studio.source ?? "script") !== "script") return runFileTemplate(job, dir, setStop, camFile, camName, white);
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

/**
 * A template on an uploaded / agent .blend (migration 051): blender_mockup's studio_tpl.py on the file itself.
 * Contract (studio-agent.md): <blend> -P studio_tpl.py -- --cam-json f --res n --samples n --template --print white.png
 * --out <dir>/t.png --print-object o --print-material m [--edits-json f]  → t_<camName>.png, _light, _uv like studio_room.py.
 */
async function runFileTemplate(job, dir, setStop, camFile, camName, white) {
  const { studio, shot } = job.input;
  if (!studio.blend_url) throw new Error("Studio chưa có file .blend");
  const tplPy = [join(SCRIPTS, "studio_tpl.py"), join(dirname(AGENT), "studio_tpl.py")].find((p) => existsSync(p));
  if (!tplPy) throw new Error("Máy dựng chưa có studio_tpl.py (blender_mockup) — chưa dựng được khung mẫu cho studio file nạp / agent");
  const blend = join(dir, "studio.blend");
  await download(studio.blend_url, blend);
  const args = [blend, "-P", tplPy, "--",
    "--cam-json", camFile, "--res", String(shot.camera.resolution ?? 1200), "--samples", String(SAMPLES),
    "--template", "--print", white, "--out", join(dir, "t.png"),
    "--print-object", studio.print_object ?? "blanket", "--print-material", studio.print_material ?? "front"];
  if (Array.isArray(studio.edits) && studio.edits.length) {
    const f = join(dir, "edits.json");
    await writeFile(f, JSON.stringify(studio.edits));
    args.push("--edits-json", f);
  }
  let tplErr = null;
  const run = blender(args, (line) => {
    if (line.startsWith("TPL_ERROR")) tplErr = line.slice(9).trim();
  });
  setStop(run.stop);
  const tail = await run.done.catch((e) => {
    if (tplErr) throw Object.assign(new Error(`File studio không đúng quy ước: ${tplErr}`), { log: e.log });
    throw e;
  });
  if (tplErr) throw Object.assign(new Error(`File studio không đúng quy ước: ${tplErr}`), { log: tail });
  const files = {};
  for (const [key, file] of [["image", `t_${camName}.png`], ["light", `t_${camName}_light.png`], ["uv", `t_${camName}_uv.png`]]) {
    const p = join(dir, file);
    if (!existsSync(p)) throw Object.assign(new Error(`studio_tpl.py không ra file ${file}`), { log: tail });
    files[key] = await upload(job.id, p, file);
  }
  return { result: { files }, log: tail };
}

/** export_glb.py on a .blend → { glb path, info (objects, blanket, glb_bytes), log }. */
async function exportGlb(blend, dir, printObject, setStop) {
  const glb = join(dir, "studio.glb");
  let info = null;
  const b = blender([blend, "-P", join(HERE, "export_glb.py"), "--", glb, "--tex", "512", "--print-object", printObject || "blanket"], (line) => {
    if (line.startsWith("STUDIO_JSON ")) info = JSON.parse(line.slice(12));
  });
  setStop(b.stop);
  const tail = await b.done;
  if (!existsSync(glb)) throw Object.assign(new Error("Blender không ra file .glb"), { log: tail });
  return { glb, info, tail };
}

/** kind "import": an uploaded .blend (already on R2) → the web .glb + its objects; the server makes it a version. */
async function runImport(job, dir, setStop) {
  const { studio, blend_url, blend_bytes } = job.input;
  if (!blend_url) throw new Error("Job import thiếu blend_url");
  const blend = join(dir, "studio.blend");
  await download(blend_url, blend);
  const { glb, info, tail } = await exportGlb(blend, dir, studio?.print_object, setStop);
  if (!info?.blanket) throw Object.assign(new Error(`Không thấy vật thể mặt in «${studio?.print_object ?? "blanket"}» trong file — sửa tên rồi nạp lại`), { log: tail });
  const files = { blend: blend_url, glb: await upload(job.id, glb, "studio.glb") };
  return { result: { files, blanket: info.blanket, glb_bytes: info.glb_bytes ?? null, blend_bytes: blend_bytes ?? statSync(blend).size, objects: info.objects ?? null }, log: tail.slice(-3000) };
}

/** Last lines of a text file (the agent's log), "" when missing. */
async function tailOf(path, lines = 40) {
  try {
    return (await readFile(path, "utf8")).split(/\r?\n/).filter(Boolean).slice(-lines).join("\n");
  } catch {
    return "";
  }
}

/**
 * kind "design_studio": the studio agent (blender_mockup, C:\studio-agent\run.cmd <jobdir>, contract studio-agent.md).
 * jobdir: in.json {mode new|edit, description, model, note} (+ in.blend for
 * edit) → out\result.json {ok, summary, cameras[{name, position, target, lens, aspect}], error?}, out\studio.blend,
 * out\preview.png, out\agent.log. One try (no retry when ok:false), ≤ AGENT_TIMEOUT; the GPU lock is held meanwhile.
 */
async function runDesign(job, dir, setStop) {
  const inp = job.input;
  if (!existsSync(AGENT)) throw new Error(`Máy dựng chưa có agent dựng studio (${AGENT})`);
  const out = join(dir, "out");
  await mkdir(out, { recursive: true });
  await writeFile(join(dir, "in.json"), JSON.stringify({
    mode: inp.mode, target: inp.target ?? "both",
    // The print mesh of the source studio: the runner splits an old whole-studio file by it (subject = that mesh).
    print_object: inp.print_object ?? inp.studio?.print_object ?? "blanket", print_material: inp.print_material ?? inp.studio?.print_material ?? "front", description: inp.description, model: inp.model, note: inp.note ?? "", job_id: job.id,
  }, null, 2));
  // Parts (contract «Chủ thể và bối cảnh»): new + scene.blend = new subject in a kept scene; new + subject.blend = new
  // scene round a kept subject; both = compose; edit + in.blend + target = change only that part.
  if (inp.mode === "edit") {
    if (!inp.in_blend) throw new Error("Sửa bằng mô tả cần file .blend hiện hành");
    await download(inp.in_blend, join(dir, "in.blend"));
  }
  if (inp.scene_blend) await download(inp.scene_blend, join(dir, "scene.blend"));
  if (inp.subject_blend) await download(inp.subject_blend, join(dir, "subject.blend"));
  const logFile = join(out, "agent.log");
  const child = spawn("cmd.exe", ["/d", "/s", "/c", AGENT, dir], { windowsHide: true, cwd: dirname(AGENT) });
  let stdout = "";
  child.stdout.on("data", (b) => (stdout = (stdout + b).slice(-20000)));
  child.stderr.on("data", (b) => (stdout = (stdout + b).slice(-20000)));
  // run.cmd only starts the scheduled task «studio-agent-run» (the agent runs as user studioagent, not our child):
  // stopping must end that task too, else the agent goes on building after a cancel.
  const stopAgent = () => {
    spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], { windowsHide: true });
    spawn("schtasks", ["/end", "/tn", AGENT_TASK], { windowsHide: true });
  };
  setStop(stopAgent);
  const killer = setTimeout(stopAgent, AGENT_TIMEOUT);
  // The page shows the log tail: sent with a beat every 30 s.
  const beat = setInterval(async () => {
    const t = (await tailOf(logFile)) || stdout.split(/\r?\n/).slice(-40).join("\n");
    api(`jobs/${job.id}/beat`, { worker: NAME, lease_seconds: LEASE, log: t }).catch(() => {});
  }, 30_000);
  const code = await new Promise((r) => child.on("close", r));
  clearTimeout(killer);
  clearInterval(beat);
  const logTail = (await tailOf(logFile, 200)) || stdout;
  let res = null;
  try {
    res = JSON.parse(await readFile(join(out, "result.json"), "utf8"));
  } catch {
    /* none */
  }
  if (code === 1 && /đang bận/.test(stdout) && !res?.ok) throw Object.assign(new Error("Agent dựng đang bận một việc khác — trả lại hàng đợi"), { log: stdout.slice(-2000), requeue: true });
  if (!res) throw Object.assign(new Error(`Agent dừng (mã ${code}) mà không có out\\result.json`), { log: logTail });
  if (!res.ok) throw Object.assign(new Error(`Agent báo không xong: ${String(res.error ?? res.summary ?? "không rõ").slice(0, 600)}`), { log: logTail });
  const blend = join(out, "studio.blend");
  if (!existsSync(blend)) throw Object.assign(new Error("Agent báo xong nhưng không có out\\studio.blend"), { log: logTail });
  const printObject = res.print_object || inp.studio?.print_object || "blanket";
  const { glb, info, tail } = await exportGlb(blend, dir, printObject, setStop);
  const files = { blend: await upload(job.id, blend, "studio.blend"), glb: await upload(job.id, glb, "studio.glb") };
  if (existsSync(join(out, "preview.png"))) files.preview = await upload(job.id, join(out, "preview.png"), "preview.png");
  if (existsSync(logFile)) files.log = await upload(job.id, logFile, "agent.log");
  for (const k of ["subject", "scene"]) if (existsSync(join(out, `${k}.blend`))) files[`${k}_blend`] = await upload(job.id, join(out, `${k}.blend`), `${k}.blend`);
  return {
    result: {
      files, target: res.target ?? inp.target ?? "both", scene: res.scene ?? null, parts: res.parts ?? null, unchanged: res.unchanged ?? null, summary: res.summary ?? "", cameras: Array.isArray(res.cameras) ? res.cameras : [],
      print_object: printObject, print_material: res.print_material || inp.studio?.print_material || "front",
      warnings: Array.isArray(res.warnings) ? res.warnings : [], print_coverage: res.print_coverage ?? null,
      product: res.product ?? null, print_size_m: Array.isArray(res.print_size_m) ? res.print_size_m : null, model_id: res.model ?? null, minutes: res.minutes ?? null, turns: res.turns ?? null,
      blanket: info?.blanket ?? null, glb_bytes: info?.glb_bytes ?? null, blend_bytes: statSync(blend).size, objects: info?.objects ?? null },
    log: `${logTail.slice(-6000)}\n---\n${tail.slice(-1500)}`,
  };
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
/** One move filmed into <dir>/video.mp4 (+ frames in <dir>/fr). */
async function filmMove(job, inp, dir, setStop) {
  if (!inp?.studio?.blend_url || !Array.isArray(inp.frames) || inp.frames.length < 2) throw new Error("Job video thiếu .blend hoặc khung hình");
  await mkdir(dir, { recursive: true });
  const blend = join(dir, "studio.blend");
  await download(inp.studio.blend_url, blend);
  const spec = join(dir, "moves.json");
  const fps = Number(inp.plan?.fps ?? 24);
  await writeFile(spec, JSON.stringify({ fps, aspect: inp.aspect ?? 0.8, resolution: inp.resolution ?? 960, engine: inp.engine ?? "EEVEE", samples: inp.samples ?? 32, depth: inp.depth ?? null, frames: inp.frames }));
  const args = [blend, "-P", join(HERE, "video_bl.py"), "--", spec, join(dir, "fr"), "--assets", join(SCRIPTS, "..", "assets"), "--print-material", inp.studio.print_material ?? "front", "--print-object", inp.studio.print_object ?? "blanket"];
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
  const timing = tail.split("\n").find((l) => l.startsWith("VIDEO_DONE")) ?? "";
  const fj = join(dir, "fr", "focus.json");
  const focus = existsSync(fj) ? JSON.parse(await readFile(fj, "utf8")) : null;
  return { mp4, poster: join(dir, "fr", `f_${mid}.png`), fps, timing, tail, focus };
}

async function runVideo(job, dir, setStop) {
  const inp = job.input;
  const r = await filmMove(job, inp, dir, setStop);
  const files = { video: await upload(job.id, r.mp4, "video.mp4"), poster: await upload(job.id, r.poster, "poster.png") };
  return { result: { files, frames: inp.frames.length, fps: r.fps, render: r.timing, ...(r.focus ? { focus: r.focus } : {}) }, log: r.tail.slice(-3000) };
}

/**
 * kind "montage" (server/studio-videos.ts makeStudioVideo): several moves, maybe of different studios, filmed one by
 * one, then joined with ffmpeg xfade (soft cross-fade, input.xfade seconds, 0 = hard cut). input.scenes[] = video inputs.
 */
async function runMontage(job, dir, setStop) {
  const inp = job.input;
  const scenes = Array.isArray(inp.scenes) ? inp.scenes : [];
  if (!scenes.length) throw new Error("Job montage không có cảnh nào");
  const clips = [];
  for (const [i, sc] of scenes.entries()) {
    api(`jobs/${job.id}/beat`, { worker: NAME, lease_seconds: LEASE, log: `cảnh ${i + 1}/${scenes.length}: ${sc.label ?? ""}` }).catch(() => {});
    const r = await filmMove(job, sc, join(dir, `s${i + 1}`), setStop);
    clips.push({ ...r, seconds: sc.frames.length / r.fps });
  }
  const out = join(dir, "montage.mp4");
  const xf = Math.max(0, Number(inp.xfade ?? 0.4));
  const args = ["-y", "-loglevel", "error"];
  for (const c of clips) args.push("-i", c.mp4);
  if (clips.length > 1) {
    let chain = "";
    let prev = "[0:v]";
    let offset = 0;
    for (let i = 1; i < clips.length; i++) {
      offset += clips[i - 1].seconds - xf;
      const lab = i === clips.length - 1 ? "[v]" : `[x${i}]`;
      chain += `${prev}[${i}:v]xfade=transition=fade:duration=${xf > 0 ? xf : 0.001}:offset=${offset.toFixed(3)}${lab};`;
      prev = lab;
    }
    args.push("-filter_complex", chain.replace(/;$/, ""), "-map", "[v]");
  }
  args.push("-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "18", "-movflags", "+faststart", out);
  const ff = spawn(FFMPEG, args, { windowsHide: true });
  let ffErr = "";
  ff.stderr.on("data", (b) => (ffErr += b));
  const code = await new Promise((r) => ff.on("close", r));
  if (code !== 0 || !existsSync(out)) throw Object.assign(new Error(`ffmpeg ghép lỗi: ${ffErr.slice(-500)}`), { log: clips.map((c) => c.timing).join("\n") });
  const files = { video: await upload(job.id, out, "montage.mp4"), poster: await upload(job.id, clips[0].poster, "poster.png") };
  const seconds = clips.reduce((t, c) => t + c.seconds, 0) - xf * (clips.length - 1);
  return { result: { files, scenes: clips.length, seconds: Math.round(seconds * 10) / 10, xfade: xf, render: clips.map((c) => c.timing) }, log: clips.map((c) => c.timing).join("\n") };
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
  const { glb, info, tail: tail2 } = await exportGlb(blend, dir, "blanket", setStop);
  const files = { blend: await upload(job.id, blend, "studio.blend"), glb: await upload(job.id, glb, "studio.glb") };
  let blendBytes = null;
  try { blendBytes = statSync(blend).size; } catch {}
  return { result: { files, blanket: info?.blanket ?? null, glb_bytes: info?.glb_bytes ?? null, blend_bytes: blendBytes, objects: info?.objects ?? null }, log: `${tail1.slice(-3000)}\n---\n${tail2.slice(-3000)}` };
}

async function work(job) {
  const dir = join(job.kind === "design_studio" ? AGENT_JOBS : WORK, job.id);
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
  const killer = setTimeout(() => stop(), job.kind === "design_studio" ? AGENT_TIMEOUT + 10 * 60_000 : TIMEOUT);
  try {
    const runner = { template: runTemplate, scene: runScene, apply: runApply, video: runVideo, montage: runMontage, import: runImport, design_studio: runDesign }[job.kind];
    if (!runner) throw new Error(`Worker chưa làm kind ${job.kind}`);
    const out = await runner(job, dir, (f) => (stop = f));
    if (cancelled) return;
    await api(`jobs/${job.id}/done`, { worker: NAME, result: out.result, log: out.log });
    log("xong", job.id);
  } catch (e) {
    if (cancelled) return;
    log(e.requeue ? "trả lại" : "hỏng", job.id, e.message);
    if (e.requeue) agentBusyUntil = Date.now() + 3 * 60_000;
    await api(`jobs/${job.id}/fail`, { worker: NAME, error: e.message, log: e.log ?? "", retry: false, requeue: e.requeue === true }).catch((x) => log("báo hỏng lỗi", x.message));
  } finally {
    clearInterval(beat);
    clearTimeout(killer);
    await rm(dir, { recursive: true, force: true }).catch(() => {});
    // a cancelled agent may still hold files for a few seconds after its task ended: try again later
    if (existsSync(dir)) setTimeout(() => rm(dir, { recursive: true, force: true }).catch(() => {}), 60_000);
  }
}

// design_studio only once the agent is installed (blender_mockup): until then those jobs wait in the queue.
const kinds = () => ["template", "scene", "apply", "video", "montage", "import", ...(existsSync(AGENT) && Date.now() > agentBusyUntil ? ["design_studio"] : [])];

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
      job = (await api("claim", { worker: NAME, kinds: kinds(), lease_seconds: LEASE }))?.job ?? null;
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
