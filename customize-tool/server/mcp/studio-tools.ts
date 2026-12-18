/**
 * Studio 3D tools (migration 045, asked 2026-12-14: "Mọi thao tác cần phải để AI như mày làm được qua mcp"). Each one
 * calls the SAME function as the web API (server/studios.ts), as the signed-in user or the task's user. Studios are
 * shared: anyone may make, change or delete one.
 *
 *   list_studios · get_studio · create_studio · update_studio · delete_studio
 *   save_studio_shot · update_studio_shot · delete_studio_shot
 *   set_base_studios · duplicate_studio_shot · list_ready_shots · get_product_shots · set_product_shots
 *
 *   render_studio_shot · list_render_jobs · get_render_job · wait_render_job · cancel_render_job   (queue, server/render-jobs.ts)
 *
 *   studio_mockup   a product's design on a shot (+ GPT relight) → product mockups or a trial (server/studio-mockups.ts)
 *   studio_relight_again · studio_repaste_relight · adopt_studio_trial   trials on the product page
 *
 *   list_studio_versions · restore_studio_version · upload_studio_blend · design_studio · redesign_studio  (studio-versions.ts)
 *
 *   plan_camera_move / render_camera_move / make_studio_video   video by words from saved shots (server/studio-videos.ts)
 *   compose_studio (studio-versions.ts) · studio_quick_mockups (studio-quick.ts)
 */

import { str } from "../ai/llm";
import * as studios from "../studios";
import * as renderJobs from "../render-jobs";
import { answer, idOf, session } from "./crud-tools";
import { OPT_TASK_ARG, json } from "./task-common";
import type { CtMcpTool } from "./tools";

const STUDIO_ARG = { studio_id: { type: "string", description: "From list_studios." } };
const CAMERA_ARG = {
  camera: {
    type: "object",
    description:
      "Blender metres, Z up: {position:[x,y,z], target:[x,y,z] (the point looked at), lens: focal length mm (36 mm sensor; 35 default), aspect: width/height (0.8 = 4:5 default), resolution?: long side px 256–4096, up?: [x,y,z] the frame's up (roll), macro?: true for a very close fabric shot (bigger fleece grain) — keep up and macro when copying a camera from get_studio}.",
  },
};
const STUDIO_FIELDS = {
  name: { type: "string", description: "Studio name." },
  kind: { type: "string", description: "room (a whole room) or prop (only a bed / sofa / rack)." },
  blend_url: { type: "string", description: "The .blend on R2 (https)." },
  glb_url: { type: "string", description: "The light .glb for the web viewer (https)." },
  config: { type: "object", description: "{place: bed | sofa (draped over the backrest) | rack | table (spread on a wooden table) | fold (folded stack on a bench), bedstyle? (place bed): auto|flat|fold|corner|skew, size: 60x80|50x60|30x40, fabric: fleece|sherpa, seeds?: number[], sun_hour?: 6–19 (sunlight patch, 15 default), jitter?: 0–3 (small random shifts, 0 default), notes?}" },
};

const MOVE_ARGS = {
  from_shot: { type: "string", description: "Start shot id (get_studio)." },
  to_shot: { type: "string", description: "End shot id — kind between." },
  kind: { type: "string", description: "push_in | pull_out | pan | orbit | truck (đi ngang / trượt máy ngang) | crane_up | crane_down | between" },
  text: { type: "string", description: "The move in words, instead of kind." },
  seconds: { type: "number", description: "1–12, default 4." },
  fps: { type: "number", description: "24 (default) or 30." },
  amount: { type: "number", description: "push/pull share 0.02–0.8 · pan/orbit degrees (+ left) · truck metres (+ left, − right, ±3) · crane metres." },
};

export const CT_MCP_STUDIO_TOOLS: CtMcpTool[] = [
  {
    name: "list_studios",
    description:
      "Studio 3D (Blender scenes to shoot mockups in): every studio, or only those a product base uses (base_product_id given, in order). Each has a short code: people say \"S7\" for code 7 — find_studio turns a code or a name into the studio. full=true adds shot counts, bases, the last build and file sizes.",
    inputSchema: { type: "object", properties: { ...OPT_TASK_ARG, base_product_id: { type: "string", description: "Optional: only this base's studios." }, full: { type: "boolean", description: "Add shots / bases / last build / sizes (the Studio 3D page list)." } } },
    callers: ["agent", "user"],
    run: async (ctx, args) => {
      const s = await session(ctx, args);
      if (args.full === true) return json(await answer(await studios.listStudioSummaries(s)));
      const base = str(args.base_product_id).trim();
      return json(await answer(await studios.listStudios(s, base ? idOf(args, "base_product_id") : null)));
    },
  },
  {
    name: "get_studio",
    description: "One studio: its files and config, its saved camera shots (status new | pending | rendering | ready | failed, template files once ready) and the product bases using it.",
    inputSchema: { type: "object", properties: { ...OPT_TASK_ARG, ...STUDIO_ARG }, required: ["studio_id"] },
    callers: ["agent", "user"],
    run: async (ctx, args) => json(await answer(await studios.getStudio(await session(ctx, args), idOf(args, "studio_id")))),
  },
  {
    name: "create_studio",
    description: "Register a studio 3D (a Blender scene already on R2). Anyone may.",
    inputSchema: { type: "object", properties: { ...OPT_TASK_ARG, ...STUDIO_FIELDS }, required: ["name"] },
    callers: ["agent", "user"],
    run: async (ctx, args) => {
      const { task_id: _t, ...body } = args;
      return json(await answer(await studios.createStudio(await session(ctx, args), body)));
    },
  },
  {
    name: "update_studio",
    description: "Change a studio: only the fields given (config is replaced whole).",
    inputSchema: { type: "object", properties: { ...OPT_TASK_ARG, ...STUDIO_ARG, ...STUDIO_FIELDS }, required: ["studio_id"] },
    callers: ["agent", "user"],
    run: async (ctx, args) => {
      const { task_id: _t, studio_id: _id, ...body } = args;
      return json(await answer(await studios.updateStudio(await session(ctx, args), idOf(args, "studio_id"), body)));
    },
  },
  {
    name: "delete_studio",
    description: "Delete a studio with its shots; bases lose the link. Only when the user asks.",
    inputSchema: { type: "object", properties: { ...OPT_TASK_ARG, ...STUDIO_ARG }, required: ["studio_id"] },
    callers: ["agent", "user"],
    run: async (ctx, args) => json(await answer(await studios.deleteStudio(await session(ctx, args), idOf(args, "studio_id")))),
  },
  {
    name: "find_studio",
    description: "A studio by what the user says: its code (\"S7\" or \"7\"), id, exact name, or a unique part of the name. Several matches → an error listing them: ask which. Answers like get_studio.",
    inputSchema: { type: "object", properties: { ...OPT_TASK_ARG, q: { type: "string", description: "S7 / 7 / name." } }, required: ["q"] },
    callers: ["agent", "user"],
    run: async (ctx, args) => json(await answer(await studios.findStudio(await session(ctx, args), str(args.q)))),
  },
  {
    name: "list_studio_objects",
    description:
      "The objects of a studio's built scene, as Blender saw them at the last build: name, type, location [x,y,z] and size [x,y,z] (Blender metres, Z up), parent. Use these names in set_studio_edits. Empty → the scene was built before 15/12/2026: build_studio_scene first.",
    inputSchema: { type: "object", properties: { ...OPT_TASK_ARG, studio_id: { type: "string", description: "Id, or a code / name (S7)." } }, required: ["studio_id"] },
    callers: ["agent", "user"],
    run: async (ctx, args) => {
      const r = (await answer(await studios.findStudio(await session(ctx, args), str(args.studio_id)))) as { studio: { code: number; name: string; objects?: unknown[]; edits?: unknown[] } };
      const st = r.studio;
      return json({ studio: `S${st.code} ${st.name}`, objects: st.objects ?? [], edits: st.edits ?? [], note: st.objects?.length ? undefined : "Chưa có danh sách vật thể: build_studio_scene rồi đọc lại." });
    },
  },
  {
    name: "update_studio_params",
    description:
      "Change a studio's build parameters (only those given; the rest kept) and, by default, rebuild its scene. Saved shots keep their cameras but their templates are stale after a rebuild: render_studio_shot each one when the build is done (wait_render_job).",
    inputSchema: {
      type: "object",
      properties: {
        ...OPT_TASK_ARG,
        studio_id: { type: "string", description: "Id, or a code / name (S7)." },
        place: { type: "string", description: "bed | sofa | rack | table | fold" },
        bedstyle: { type: "string", description: "auto | flat | fold | corner | skew (place bed)" },
        size: { type: "string", description: "60x80 | 50x60 | 30x40" },
        fabric: { type: "string", description: "fleece | sherpa" },
        seed: { type: "integer", description: "Cloth seed of the build (how the blanket falls)." },
        sun_hour: { type: "number", description: "6–19: where the sunlight patch falls." },
        jitter: { type: "number", description: "0–3: small random shifts like a real studio." },
        rebuild: { type: "boolean", description: "Rebuild now (default true)." },
      },
      required: ["studio_id"],
    },
    callers: ["agent", "user"],
    run: async (ctx, args) => {
      const s = await session(ctx, args);
      const r = (await answer(await studios.findStudio(s, str(args.studio_id)))) as { studio: { id: string; config: Record<string, unknown> } };
      const config: Record<string, unknown> = { ...r.studio.config };
      for (const k of ["place", "bedstyle", "size", "fabric", "sun_hour", "jitter"]) if (args[k] !== undefined && args[k] !== null) config[k] = args[k];
      if (args.seed !== undefined && args.seed !== null) {
        const seed = Number(args.seed);
        const rest = Array.isArray(config.seeds) ? (config.seeds as number[]).filter((n) => n !== seed) : [];
        config.seeds = [seed, ...rest];
        delete config.glb_seed;
      }
      const upd = await answer(await studios.updateStudio(s, r.studio.id, { config }));
      if (args.rebuild === false) return json(upd);
      return json({ ...(upd as object), build: await answer(await renderJobs.buildStudioScene(s, r.studio.id)) });
    },
  },
  {
    name: "set_studio_edits",
    description:
      "Deep edits of a studio's scene, the WHOLE list (empty removes all), applied in order at the next build_studio_scene. Each: {op:\"move\", object, to?:[x,y,z] | by?:[dx,dy,dz]} · {op:\"rotate\", object, z_deg} · {op:\"scale\", object, factor 0.2–5} · {op:\"hide\", object} · {op:\"material\", object, color:\"#rrggbb\", roughness?} · {op:\"add\", asset: ClassicNightstand_01 | ceramic_vase_01 | potted_plant_01 | throw_pillows_01 | wicker_basket_02, name?, at:[x,y,z] (bottom centre), z_deg?, scale?}. move.to / location = the bounding-box centre. object = a name from list_studio_objects; metres, Z up. Read list_studio_objects first (it shows the current edits). Applied only once the render machine's studio_room.py supports --edits-json; until then they are saved but have no effect.",
    inputSchema: { type: "object", properties: { ...OPT_TASK_ARG, studio_id: { type: "string", description: "Id, or a code / name (S7)." }, edits: { type: "array", description: "The whole list of edits (see above).", items: { type: "object" } } }, required: ["studio_id", "edits"] },
    callers: ["agent", "user"],
    run: async (ctx, args) => {
      const s = await session(ctx, args);
      const r = (await answer(await studios.findStudio(s, str(args.studio_id)))) as { studio: { id: string } };
      return json(await answer(await studios.setStudioEdits(s, r.studio.id, { edits: args.edits })));
    },
  },
  {
    name: "duplicate_studio",
    description: "Copy a studio (config, edits, shot cameras) under a new name — try changes on the copy. The copy has no files: build_studio_scene it.",
    inputSchema: { type: "object", properties: { ...OPT_TASK_ARG, studio_id: { type: "string", description: "Id, or a code / name (S7)." }, name: { type: "string", description: "Optional; default \"<name> (bản sao)\"." } }, required: ["studio_id"] },
    callers: ["agent", "user"],
    run: async (ctx, args) => {
      const s = await session(ctx, args);
      const r = (await answer(await studios.findStudio(s, str(args.studio_id)))) as { studio: { id: string } };
      return json(await answer(await studios.duplicateStudio(s, r.studio.id, { name: args.name })));
    },
  },
  {
    name: "save_studio_shot",
    description: "Save a camera angle on a studio (what the web viewer's \"Lưu góc\" does). Its Blender template is rendered once, then every design is laid on it.",
    inputSchema: {
      type: "object",
      properties: { ...OPT_TASK_ARG, ...STUDIO_ARG, name: { type: "string", description: "Shot name, e.g. \"Cận chăn trên giường\"." }, ...CAMERA_ARG, seed: { type: "integer", description: "Cloth simulation seed (how the blanket falls); 0 default." } },
      required: ["studio_id", "name", "camera"],
    },
    callers: ["agent", "user"],
    run: async (ctx, args) => json(await answer(await studios.createShot(await session(ctx, args), idOf(args, "studio_id"), { name: args.name, camera: args.camera, seed: args.seed }))),
  },
  {
    name: "update_studio_shot",
    description: "Rename a shot or change its camera / seed (a changed camera or seed sets it back to status new: rendered again).",
    inputSchema: {
      type: "object",
      properties: { ...OPT_TASK_ARG, ...STUDIO_ARG, shot_id: { type: "string", description: "From get_studio." }, name: { type: "string", description: "New name." }, ...CAMERA_ARG, seed: { type: "integer", description: "New cloth seed." }, relight_prompt: { type: "string", description: "The shot's own GPT relight prompt, used for every product tried on it (\"\" = back to the system default)." } },
      required: ["studio_id", "shot_id"],
    },
    callers: ["agent", "user"],
    run: async (ctx, args) =>
      json(await answer(await studios.updateShot(await session(ctx, args), idOf(args, "studio_id"), idOf(args, "shot_id"), { name: args.name, camera: args.camera, seed: args.seed }))),
  },
  {
    name: "delete_studio_shot",
    description: "Delete a saved shot. Only when the user asks.",
    inputSchema: { type: "object", properties: { ...OPT_TASK_ARG, ...STUDIO_ARG, shot_id: { type: "string", description: "From get_studio." } }, required: ["studio_id", "shot_id"] },
    callers: ["agent", "user"],
    run: async (ctx, args) => json(await answer(await studios.deleteShot(await session(ctx, args), idOf(args, "studio_id"), idOf(args, "shot_id")))),
  },
  {
    name: "build_studio_scene",
    description:
      "Build a studio's scene on the render machine from its config (place, size, fabric, bedstyle, seed = config.glb_seed or the first of config.seeds): the .blend for renders + the light .glb the web viewer shows. Done → the studio has blend_url, glb_url and config.blanket (centre + size, Blender metres). Run it once after create_studio or after changing the config; ~1–2 min: wait_render_job.",
    inputSchema: { type: "object", properties: { ...OPT_TASK_ARG, ...STUDIO_ARG }, required: ["studio_id"] },
    callers: ["agent", "user"],
    run: async (ctx, args) => json(await answer(await renderJobs.buildStudioScene(await session(ctx, args), idOf(args, "studio_id")))),
  },
  {
    name: "render_studio_shot",
    description:
      "Queue the Blender template of a saved shot on the render machine (next-pc-02): the scene with the print face blank + its light and uv maps, rendered once, then every design is laid on it. Answers the job; an already queued one is given back instead of a second. The machine being off just leaves it waiting. A template takes minutes: wait_render_job.",
    inputSchema: { type: "object", properties: { ...OPT_TASK_ARG, ...STUDIO_ARG, shot_id: { type: "string", description: "From get_studio." } }, required: ["studio_id", "shot_id"] },
    callers: ["agent", "user"],
    run: async (ctx, args) => json(await answer(await renderJobs.renderShot(await session(ctx, args), idOf(args, "studio_id"), idOf(args, "shot_id")))),
  },
  {
    name: "studio_mockup",
    description:
      "Lay a product's design on a saved shot whose template is ready (shot status ready): the render machine pastes the design on the blanket's print face (the Blender frame, ~1 min incl. queue), then GPT redraws that frame as a real photo on the Flexi server (one gpt-image call, ~1–3 min) with the fabric of the product's base (fleece / fleece & sherpa / woven prompt, lib/studio-prompts.ts) — every Studio 3D picture is AI-drawn since 2026-12-18; relight: false only for a free Blender-only check of the frame. Mockups: \"Studio 3D · <shot>\" (Blender) and \"… · ánh sáng GPT\" (AI). Answers the job: wait_render_job, then its result has mockup (Blender url) and relight (running | done | failed: …, relight_url = the AI picture).",
    inputSchema: {
      type: "object",
      properties: { ...OPT_TASK_ARG, ...STUDIO_ARG, shot_id: { type: "string", description: "A ready shot (get_studio)." }, product_id: { type: "string", description: "The product (kind product) whose design to lay. Or give design_url instead." }, design_url: { type: "string", description: "Try a loose design picture (https url of a PNG/JPEG) instead of a product — the result stays on the job only (result.mockup), no product's Mockups." }, relight: { type: "boolean", description: "Default true: GPT redraws the Blender frame as a real photo (1 gpt-image quota call). false = Blender frame only (free check)." }, trial: { type: "boolean", description: "With product_id: keep the pictures on the job only (a try, shown on the product page under Mockup Studio 3D) — adopt_studio_trial puts one into the product's mockups. Default false (straight into mockups)." }, prompt: { type: "string", description: "A one-off GPT relight prompt for this try. Omitted: the shot's relight_prompt (update_studio_shot), else the base's fabric prompt, else the system default. The prompt used is in the job input (prompt, prompt_level system|fabric|shot|temp, fabric)." } },
      required: ["studio_id", "shot_id"],
    },
    callers: ["agent", "user"],
    run: async (ctx, args) => {
      const { studioMockup } = await import("../studio-mockups");
      let design_data: string | undefined;
      if (!args.product_id && typeof args.design_url === "string") {
        const res = await fetch(args.design_url);
        if (!res.ok) throw new Error(`Không tải được design_url: HTTP ${res.status}`);
        design_data = `data:${res.headers.get("content-type")?.split(";")[0] || "image/png"};base64,${Buffer.from(await res.arrayBuffer()).toString("base64")}`;
      }
      const extra = { relight: args.relight !== false, trial: args.trial === true, prompt: typeof args.prompt === "string" ? args.prompt : undefined };
      const body = args.product_id ? { product_id: idOf(args, "product_id"), ...extra } : { design_data, ...extra };
      return json(await answer(await studioMockup(await session(ctx, args), idOf(args, "studio_id"), idOf(args, "shot_id"), body)));
    },
  },
  {
    name: "dismiss_studio_trial",
    description: "Hide a Studio 3D try from its product page (the «Bỏ» button on «Ảnh thử»). Pictures already put into Mockups stay.",
    inputSchema: { type: "object", properties: { ...OPT_TASK_ARG, job_id: { type: "string", description: "The apply job made with trial: true (list_render_jobs {product_id})." } }, required: ["job_id"] },
    callers: ["agent", "user"],
    run: async (ctx, args) => json(await answer(await (await import("../studio-mockups")).dismissTrial(await session(ctx, args), idOf(args, "job_id")))),
  },
  {
    name: "get_studio_relight_prompt",
    description: "The GPT relight prompt «Từ 3D» uses: the system default, fabric (the per-base fabric prompts: fleece, sherpa, woven — the one used when the shot has none), and with shot_id that shot's own prompt (set by update_studio_shot {relight_prompt}) and which one wins. A one-off prompt goes in studio_mockup {prompt} / studio_relight_again {prompt}.",
    inputSchema: { type: "object", properties: { ...OPT_TASK_ARG, studio_id: { type: "string", description: "Optional, with shot_id." }, shot_id: { type: "string", description: "Optional." } } },
    callers: ["agent", "user"],
    run: async (ctx, args) => {
      const { RELIGHT_PROMPT } = await import("../../lib/studio-prompts");
      const { FABRIC_PROMPTS } = await import("../../lib/studio-prompts");
      const fabric = Object.fromEntries(FABRIC_PROMPTS.map((f) => [f.label, f.prompt]));
      if (!args.shot_id || !args.studio_id) return json({ system: RELIGHT_PROMPT, fabric });
      const d = (await answer(await studios.findStudio(await session(ctx, args), str(args.studio_id)))) as { shots?: Array<{ id: string; name: string; relight_prompt?: string | null }> };
      const shot = (d.shots ?? []).find((x) => x.id === str(args.shot_id).trim());
      if (!shot) throw new Error("Không thấy góc này trong studio");
      return json({ system: RELIGHT_PROMPT, fabric, shot: shot.relight_prompt || null, used: shot.relight_prompt ? "shot" : "fabric of the product's base (else system)" });
    },
  },
  {
    name: "studio_relight_again",
    description: "Run GPT relight again on a Studio 3D try (an apply job that already has its Blender picture), optionally with a new prompt — one gpt-image quota call, ~1–3 min. The new picture replaces result.relight_url; wait_render_job does not wait for it: poll get_render_job until result.relight is done | failed.",
    inputSchema: { type: "object", properties: { ...OPT_TASK_ARG, job_id: { type: "string", description: "The apply job (studio_mockup)." }, prompt: { type: "string", description: "New prompt (omitted: the one the job used)." } }, required: ["job_id"] },
    callers: ["agent", "user"],
    run: async (ctx, args) => json(await answer(await (await import("../studio-mockups")).relightAgain(await session(ctx, args), idOf(args, "job_id"), { prompt: args.prompt }))),
  },
  {
    name: "studio_repaste_relight",
    description: "Remake a Studio 3D try's relit picture from its kept GPT picture (result.relight_raw) — NO GPT call, free, a few seconds, answers when done. mode \"ai\" (default): the GPT picture as is (the standard since 2026-12-18 — real fabric, the AI redraw keeps the design close); mode \"paste\": the Blender print face pasted over it (only when the AI got text/design wrong). The new picture replaces result.relight_url; product mockups made from the old one (non-trial job, or adopted) get the new file in place. Answers {relight_url, old_url, mockups_updated}. 409 when the job has no relight_raw (then studio_relight_again).",
    inputSchema: { type: "object", properties: { ...OPT_TASK_ARG, job_id: { type: "string", description: "The apply job (list_render_jobs {product_id})." }, mode: { type: "string", description: "ai | paste. ai (default) = GPT picture as is; paste = Blender print face pasted over it." } }, required: ["job_id"] },
    callers: ["agent", "user"],
    run: async (ctx, args) => json(await answer(await (await import("../studio-mockups")).repasteRelight(await session(ctx, args), idOf(args, "job_id"), { mode: args.mode }))),
  },
  {
    name: "adopt_studio_trial",
    description: "Put a Studio 3D try's picture into its product's mockups (beside the AI mockups): pick blender (raw render) or relight (the GPT picture). Can be called again any time: if that picture is still in the product's Mockups it answers already:true (no duplicate); if it was deleted there it is put in again.",
    inputSchema: { type: "object", properties: { ...OPT_TASK_ARG, job_id: { type: "string", description: "The apply job made with trial: true." }, pick: { type: "string", description: "blender | relight" } }, required: ["job_id", "pick"] },
    callers: ["agent", "user"],
    run: async (ctx, args) => json(await answer(await (await import("../studio-mockups")).adoptTrial(await session(ctx, args), idOf(args, "job_id"), { pick: args.pick }))),
  },
  {
    name: "plan_camera_move",
    description:
      "Plan a video camera move by words, no keyframes: from a saved shot, a named kind (push_in, pull_out, pan, orbit, truck = slide sideways «đi ngang / trượt máy ngang», crane_up, crane_down, between = from_shot to to_shot) OR a sentence in text (Vietnamese/English: \"v\u00f2ng quanh ch\u0103n 60 \u0111\u1ed9 sang ph\u1ea3i, 4 gi\u00e2y\", \"\u0111\u1ea9y v\u00e0o 40%\", \"n\u00e2ng c\u1ea7n 50 cm\"). amount: push/pull share of the distance (0.35), pan/orbit degrees (+ left, \u2212 right), crane metres. seconds 1\u201312 (default 4), fps 24|30 (default 24). Answers the plan + one camera per frame (Blender metres) \u2014 nothing is saved or rendered. Show the user the plan, then render_camera_move with the same arguments.",
    inputSchema: {
      type: "object",
      properties: {
        ...OPT_TASK_ARG,
        ...STUDIO_ARG,
        ...MOVE_ARGS,
      },
      required: ["studio_id", "from_shot"],
    },
    callers: ["agent", "user"],
    run: async (ctx, args) => {
      const { planCameraMove } = await import("../studio-videos");
      const r = (await answer(await planCameraMove(await session(ctx, args), idOf(args, "studio_id"), args))) as { frames?: unknown[] } & Record<string, unknown>;
      const f = Array.isArray(r.frames) ? r.frames : [];
      return json({ ...r, frames: f.length, first: f[0], last: f[f.length - 1] });
    },
  },
  {
    name: "render_camera_move",
    description:
      "Film a camera move (same arguments as plan_camera_move) on the render machine: EEVEE on the studio's .blend, mp4 H.264. product_id: that product's design on the blanket (else white). resolution: long side px 480\u20131920 (960 default). Time \u2248 0.6\u20131.5 s per frame + ~1 min to open the scene (4 s at 24 fps \u2248 2\u20133 min). quality \"depth\" = Cycles + shallow focus + thin mist (slower, see guide). One video per studio at a time. Answers the job: wait_render_job \u2192 result.files.video (mp4) and files.poster.",
    inputSchema: {
      type: "object",
      properties: {
        ...OPT_TASK_ARG,
        ...STUDIO_ARG,
        ...MOVE_ARGS,
        product_id: { type: "string", description: "Optional: the product whose design goes on the blanket." },
        resolution: { type: "number", description: "Long side px 480–1920, default 960." },
        quality: { type: "string", description: "fast (default: EEVEE) | depth (Cycles + shallow focus on the target + thin mist — more depth, slower, see guide)." },
      },
      required: ["studio_id", "from_shot"],
    },
    callers: ["agent", "user"],
    run: async (ctx, args) => {
      const { renderCameraMove } = await import("../studio-videos");
      return json(await answer(await renderCameraMove(await session(ctx, args), idOf(args, "studio_id"), args)));
    },
  },
  {
    name: "list_render_jobs",
    description: "The latest 50 render jobs, optionally of one shot, one status (pending | running | done | failed | cancelled) or one product (product_id: its Studio 3D tries = the product page's «Ảnh thử»; result.dismissed = hidden there).",
    inputSchema: { type: "object", properties: { ...OPT_TASK_ARG, shot_id: { type: "string", description: "Optional." }, status: { type: "string", description: "Optional." }, product_id: { type: "string", description: "Optional: the Studio 3D tries of this product." } } },
    callers: ["agent", "user"],
    run: async (ctx, args) => {
      const shot = str(args.shot_id).trim();
      const product = str(args.product_id).trim();
      return json(await answer(await renderJobs.listRenderJobs(await session(ctx, args), shot ? idOf(args, "shot_id") : null, str(args.status).trim() || null, product ? idOf(args, "product_id") : null)));
    },
  },
  {
    name: "get_render_job",
    description: "One render job: status, worker, attempts, error, log tail, result files.",
    inputSchema: { type: "object", properties: { ...OPT_TASK_ARG, job_id: { type: "string", description: "From render_studio_shot / list_render_jobs." } }, required: ["job_id"] },
    callers: ["agent", "user"],
    run: async (ctx, args) => json(await answer(await renderJobs.getRenderJob(await session(ctx, args), idOf(args, "job_id")))),
  },
  {
    name: "wait_render_job",
    description: "Wait (≤ 55 s) until a render job is done, failed or cancelled; still pending/running after that → its state now (call again).",
    inputSchema: { type: "object", properties: { ...OPT_TASK_ARG, job_id: { type: "string", description: "The job." } }, required: ["job_id"] },
    callers: ["agent", "user"],
    run: async (ctx, args) => {
      const s = await session(ctx, args);
      const id = idOf(args, "job_id");
      const until = Date.now() + 55_000;
      for (;;) {
        const out = await answer(await renderJobs.getRenderJob(s, id));
        const st = (out.job as { status?: string } | undefined)?.status;
        if (st !== "pending" && st !== "running") return json(out);
        if (Date.now() > until) return json({ ...out, still: "not finished — call wait_render_job again" });
        await new Promise((r) => setTimeout(r, 4000));
      }
    },
  },
  {
    name: "cancel_render_job",
    description: "Stop a pending or running render job (the worker drops it at its next heartbeat). Only when the user asks.",
    inputSchema: { type: "object", properties: { ...OPT_TASK_ARG, job_id: { type: "string", description: "The job." } }, required: ["job_id"] },
    callers: ["agent", "user"],
    run: async (ctx, args) => json(await answer(await renderJobs.cancelRenderJob(await session(ctx, args), idOf(args, "job_id")))),
  },
  {
    name: "duplicate_studio_shot",
    description: "Copy a shot (same camera, seed and relight prompt) under a new name — e.g. to keep your own GPT prompt on it (update_studio_shot {relight_prompt}). A ready template is reused, no render; changing the copy's camera sets it back to new.",
    inputSchema: { type: "object", properties: { ...OPT_TASK_ARG, ...STUDIO_ARG, shot_id: { type: "string", description: "The shot to copy." }, name: { type: "string", description: "Default \"<name> (bản sao)\"." } }, required: ["studio_id", "shot_id"] },
    callers: ["agent", "user"],
    run: async (ctx, args) => json(await answer(await studios.duplicateShot(await session(ctx, args), idOf(args, "studio_id"), idOf(args, "shot_id"), { name: args.name }))),
  },
  {
    name: "list_ready_shots",
    description: "Every ready shot of every studio (with its studio's name / config: place, size, fabric) — what a product can pin.",
    inputSchema: { type: "object", properties: { ...OPT_TASK_ARG } },
    callers: ["agent", "user"],
    run: async (ctx, args) => json(await answer(await studios.listReadyShots(await session(ctx, args)))),
  },
  {
    name: "get_product_shots",
    description: "The Studio 3D shots a product's page offers: base (from its product base's studios, inherited) and pinned (the product's own, set_product_shots).",
    inputSchema: { type: "object", properties: { ...OPT_TASK_ARG, product_id: { type: "string", description: "The product." } }, required: ["product_id"] },
    callers: ["agent", "user"],
    run: async (ctx, args) => json(await answer(await studios.productShots(await session(ctx, args), idOf(args, "product_id")))),
  },
  {
    name: "set_product_shots",
    description: "A product's own pinned Studio 3D shots, in order — the WHOLE list (empty = only the base's shots). Any ready shot of any studio (list_ready_shots); no need to link its studio to the base.",
    inputSchema: { type: "object", properties: { ...OPT_TASK_ARG, product_id: { type: "string", description: "The product." }, shot_ids: { type: "array", items: { type: "string" }, description: "Shot ids." } }, required: ["product_id", "shot_ids"] },
    callers: ["agent", "user"],
    run: async (ctx, args) => json(await answer(await studios.setProductShots(await session(ctx, args), idOf(args, "product_id"), { shot_ids: args.shot_ids }))),
  },
  {
    name: "set_base_studios",
    description: "The studios a product base uses, in order — the WHOLE list (an empty list removes all). Read list_studios {base_product_id} first to keep the others.",
    inputSchema: {
      type: "object",
      properties: { ...OPT_TASK_ARG, base_product_id: { type: "string", description: "From list_base_products." }, studio_ids: { type: "array", items: { type: "string" }, description: "Studio ids, first = shown first." } },
      required: ["base_product_id", "studio_ids"],
    },
    callers: ["agent", "user"],
    run: async (ctx, args) => json(await answer(await studios.setBaseStudios(await session(ctx, args), idOf(args, "base_product_id"), { studio_ids: args.studio_ids }))),
  },

  /* ---- versions, uploaded .blend, the studio agent (server/studio-versions.ts, migration 051) ---- */
  {
    name: "list_studio_versions",
    description: "A studio's versions, newest first: n, source (script = built from parameters | upload = a .blend put in by hand | agent = the studio agent), who, when, note, files; agent versions carry meta.preview / summary / log / model. The studio's current one is studio.version.",
    inputSchema: { type: "object", properties: { ...OPT_TASK_ARG, studio_id: { type: "string", description: "Id, or a code / name (S7)." } }, required: ["studio_id"] },
    callers: ["agent", "user"],
    run: async (ctx, args) => {
      const s = await session(ctx, args);
      const r = (await answer(await studios.findStudio(s, str(args.studio_id)))) as { studio: { id: string } };
      return json(await answer(await (await import("../studio-versions")).listVersions(s, r.studio.id)));
    },
  },
  {
    name: "restore_studio_version",
    description: "Make an older version of a studio current again (its files stay on R2). Shots go back to ready when a template was rendered on that version, else to new (render again). The studio's bases use it at once — for a studio used by a base, duplicate_studio first unless the user said otherwise.",
    inputSchema: { type: "object", properties: { ...OPT_TASK_ARG, studio_id: { type: "string", description: "Id, or a code / name (S7)." }, n: { type: "number", description: "The version number (list_studio_versions)." } }, required: ["studio_id", "n"] },
    callers: ["agent", "user"],
    run: async (ctx, args) => {
      const s = await session(ctx, args);
      const r = (await answer(await studios.findStudio(s, str(args.studio_id)))) as { studio: { id: string } };
      return json(await answer(await (await import("../studio-versions")).restoreVersion(s, r.studio.id, Math.round(Number(args.n)))));
    },
  },
  {
    name: "upload_studio_blend",
    description: "Put a .blend made elsewhere into Studio 3D: a new studio (name) or the next version of one (studio_id). Give url (https, the file). A local file path works only through the local flexiprint MCP (flexiprint_upload_studio_blend). The render machine then exports the web .glb + the object list (job kind import → wait_render_job); done → a version with source upload. print_object / print_material = the print face's object and material names in the file (default blanket / front). Then save shots and render them like any studio.",
    inputSchema: {
      type: "object",
      properties: {
        ...OPT_TASK_ARG,
        url: { type: "string", description: "https url of the .blend (≤ 400 MB)." },
        studio_id: { type: "string", description: "A studio (id / S7 / name) → its next version. Omit to make a new studio." },
        name: { type: "string", description: "The new studio's name (when no studio_id)." },
        print_object: { type: "string", description: "Object carrying the print (default blanket)." },
        print_material: { type: "string", description: "Its print material (default front)." },
        note: { type: "string", description: "What changed (shown in the version list)." },
      },
      required: ["url"],
    },
    callers: ["agent", "user"],
    run: async (ctx, args) => {
      const s = await session(ctx, args);
      let studio_id: string | undefined;
      if (args.studio_id) studio_id = ((await answer(await studios.findStudio(s, str(args.studio_id)))) as { studio: { id: string } }).studio.id;
      return json(await answer(await (await import("../studio-versions")).uploadBlend(s, { url: str(args.url), studio_id, name: args.name ? str(args.name) : undefined, print_object: args.print_object ? str(args.print_object) : undefined, print_material: args.print_material ? str(args.print_material) : undefined, note: args.note ? str(args.note) : undefined })));
    },
  },
  {
    name: "design_studio",
    description: "Have the studio agent (an AI on the render machine that only builds Blender scenes) build a NEW studio from a description. One try, up to ~45 min, no automatic retry; the studio appears at once (no files yet) with a design_studio job → wait_render_job (or get_studio: work.status / work.log). Any product (blanket, pillow, mug, poster…): the description names it; the agent reports which mesh / material carries the print (the studio's print_object / print_material follow it). Done → version 1 (source agent, label «agent dựng · bản 1») + shots made from the agent's cameras (status new: render_studio_shot them). A studio has two parts: the SUBJECT (the printed product) and the SCENE (everything else); scene_from / subject_from keep one part of another studio. The version meta (get_studio / list_studio_versions) has target, parts {subject, scene: objects, mb, url of subject.blend / scene.blend} and unchanged {scene|subject: true = the kept part measured unchanged}. model: opus (Claude Opus, default) | fable (Claude Fable) | sol | astra (ChatGPT) | swe-2 (Devin) — use the one the user names.",
    inputSchema: {
      type: "object",
      properties: {
        ...OPT_TASK_ARG,
        description: { type: "string", description: "Plain words, any product: what product carries the print and how big, where it sits in the scene, the room / setting, the light. Missing details → the agent chooses. With scene_from: only the new product; with subject_from: only the new scene («trải trên sàn», «treo thẳng lên tường»)." },
        model: { type: "string", description: "opus | fable | sol | astra | swe-2 (default opus)." },
        name: { type: "string", description: "Studio name (default from the description)." },
        scene_from: { type: "string", description: "Optional studio (id / S7 / name): keep ITS scene (room, light, cameras) and build a new subject (product) in it." },
        subject_from: { type: "string", description: "Optional studio (id / S7 / name): keep ITS subject (the printed product) and build a new scene round it. Both scene_from and subject_from = compose (see compose_studio)." },
      },
      required: ["description"],
    },
    callers: ["agent", "user"],
    run: async (ctx, args) => json(await answer(await (await import("../studio-versions")).designStudio(await session(ctx, args), args))),
  },
  {
    name: "redesign_studio",
    description: "Have the studio agent change an existing studio by words (its current .blend is handed over); done → the next version (source agent). The bases using the studio see the new version at once — for a studio used by a base, duplicate_studio first unless the user said otherwise. Same model choice and timing as design_studio.",
    inputSchema: {
      type: "object",
      properties: { ...OPT_TASK_ARG, studio_id: { type: "string", description: "Id, or a code / name (S7)." }, description: { type: "string", description: "What to change." }, model: { type: "string", description: "opus | fable | sol | astra | swe-2 (default opus)." }, target: { type: "string", description: "subject (sửa chủ thể: only the product, the scene must stay the same) | scene (sửa bối cảnh: the product stays) | both (sửa tự do, default)." } },
      required: ["studio_id", "description"],
    },
    callers: ["agent", "user"],
    run: async (ctx, args) => {
      const s = await session(ctx, args);
      const r = (await answer(await studios.findStudio(s, str(args.studio_id)))) as { studio: { id: string } };
      return json(await answer(await (await import("../studio-versions")).redesignStudio(s, r.studio.id, { description: args.description, model: args.model, target: args.target })));
    },
  },
  {
    name: "compose_studio",
    description: "Ghép: put the SUBJECT (printed product) of studio A into the SCENE of studio B → a new studio, built by the studio agent (same timing and job as design_studio). The new studio gets A's print object / material. Result version meta: parts + unchanged.",
    inputSchema: {
      type: "object",
      properties: {
        ...OPT_TASK_ARG,
        subject_from: { type: "string", description: "Studio A (id / S7 / name) — its product." },
        scene_from: { type: "string", description: "Studio B (id / S7 / name) — its scene." },
        description: { type: "string", description: "Optional: how to place it (default: placed naturally)." },
        model: { type: "string", description: "opus | fable | sol | astra | swe-2 (default opus)." },
        name: { type: "string", description: "Default «Ghép — A × B»." },
      },
      required: ["subject_from", "scene_from"],
    },
    callers: ["agent", "user"],
    run: async (ctx, args) => json(await answer(await (await import("../studio-versions")).designStudio(await session(ctx, args), args))),
  },
  {
    name: "make_studio_video",
    description: "One mp4 from several camera moves, possibly of different studios, joined with soft cross-fades (xfade seconds, 0.4 default; 0 = hard cut). Each scene: {studio_id (id / S7 / name), shot (shot id or its name, fuzzy), kind or text (as plan_camera_move; default push_in), seconds (default 3, longer than xfade), amount?}. product_id: that product's design on every scene's print face. Every scene uses the first scene's frame shape. quality as render_camera_move (applies to every scene). Time ≈ the sum of render_camera_move per scene. Answers the job (kind montage): wait_render_job → result.files.video, files.poster.",
    inputSchema: {
      type: "object",
      properties: {
        ...OPT_TASK_ARG,
        scenes: { type: "array", items: { type: "object" }, description: "[{studio_id, shot, kind?|text?, seconds?, amount?}] 1–12." },
        product_id: { type: "string", description: "Optional product whose design to show." },
        xfade: { type: "number", description: "Cross-fade seconds 0–2, default 0.4." },
        fps: { type: "number", description: "24 (default) or 30." },
        resolution: { type: "number", description: "Long side px 480–1920, default 960." },
        quality: { type: "string", description: "fast (default: EEVEE) | depth (Cycles + shallow focus on the target + thin mist — more depth, slower, see guide)." },
      },
      required: ["scenes"],
    },
    callers: ["agent", "user"],
    run: async (ctx, args) => json(await answer(await (await import("../studio-videos")).makeStudioVideo(await session(ctx, args), args))),
  },
  {
    name: "studio_quick_mockups",
    description: "«Làm cho xong»: one product (product_id, or its Shopify link) + a few shot names in plain words («giường», «giá treo», «sofa» — fuzzy, the product's base/pinned shots first, then any ready shot) → a Studio 3D mockup per shot (studio_mockup), AI-drawn from the Blender frame (relight default true, false = Blender only), + when video one montage of those shots (push_in 3 s each). trial default true (pictures stay as tries on the product page; adopt_studio_trial to keep). Answers {product, jobs [{shot, studio, job_id}], missing (names with no ready shot), video {job_id}} → wait_render_job each, or list_render_jobs {product_id}.",
    inputSchema: {
      type: "object",
      properties: {
        ...OPT_TASK_ARG,
        product: { type: "string", description: "Product id or Shopify product link." },
        shots: { type: "array", items: { type: "string" }, description: "Shot names in words." },
        relight: { type: "boolean", description: "Default true: AI picture per shot (1 gpt-image call per shot); false = Blender only." },
        video: { type: "boolean", description: "Also one video joining the shots." },
        trial: { type: "boolean", description: "Default true; false = straight into the product's mockups." },
      },
      required: ["product", "shots"],
    },
    callers: ["agent", "user"],
    run: async (ctx, args) => json(await answer(await (await import("../studio-quick")).quickMockups(await session(ctx, args), args))),
  },
];
