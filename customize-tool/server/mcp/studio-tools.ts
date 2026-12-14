/**
 * Studio 3D tools (migration 045, asked 2026-12-14: "Mọi thao tác cần phải để AI như mày làm được qua mcp"). Each one
 * calls the SAME function as the web API (server/studios.ts), as the signed-in user or the task's user. Studios are
 * shared: anyone may make, change or delete one.
 *
 *   list_studios · get_studio · create_studio · update_studio · delete_studio
 *   save_studio_shot · update_studio_shot · delete_studio_shot
 *   set_base_studios
 *
 * Rendering a shot's template, laying designs and relight come with the render queue (plan step 2+).
 */

import { str } from "../ai/llm";
import * as studios from "../studios";
import { answer, idOf, session } from "./crud-tools";
import { OPT_TASK_ARG, json } from "./task-common";
import type { CtMcpTool } from "./tools";

const STUDIO_ARG = { studio_id: { type: "string", description: "From list_studios." } };
const CAMERA_ARG = {
  camera: {
    type: "object",
    description:
      "Blender metres, Z up: {position:[x,y,z], target:[x,y,z] (the point looked at), lens: focal length mm (36 mm sensor; 35 default), aspect: width/height (0.8 = 4:5 default), resolution?: long side px 256–4096}.",
  },
};
const STUDIO_FIELDS = {
  name: { type: "string", description: "Studio name." },
  kind: { type: "string", description: "room (a whole room) or prop (only a bed / sofa / rack)." },
  blend_url: { type: "string", description: "The .blend on R2 (https)." },
  glb_url: { type: "string", description: "The light .glb for the web viewer (https)." },
  config: { type: "object", description: "{place: bed|sofa|rack, bedstyle?, size: 60x80|50x60|30x40, fabric: fleece|sherpa, seeds?: number[], notes?}" },
};

export const CT_MCP_STUDIO_TOOLS: CtMcpTool[] = [
  {
    name: "list_studios",
    description: "Studio 3D (Blender scenes to shoot mockups in): every studio, or only those a product base uses (base_product_id given, in order).",
    inputSchema: { type: "object", properties: { ...OPT_TASK_ARG, base_product_id: { type: "string", description: "Optional: only this base's studios." } } },
    callers: ["agent", "user"],
    run: async (ctx, args) => {
      const s = await session(ctx, args);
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
      properties: { ...OPT_TASK_ARG, ...STUDIO_ARG, shot_id: { type: "string", description: "From get_studio." }, name: { type: "string", description: "New name." }, ...CAMERA_ARG, seed: { type: "integer", description: "New cloth seed." } },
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
];
