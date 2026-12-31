/**
 * Run an AI photo style (a ct_ai_styles row) on the team's image model — GPT Image 2.5 on the company API
 * (server/pack-images.ts drawImage, quality high; asked 2026-10-15: no fal, no other model family). With
 * CT_AI_STYLE_PROVIDER=apimart the same family is drawn on APIMart first (ai/apimart.ts: paid, ~18 s instead of ~50),
 * the company API taking over whenever that fails (asked 2027-01-01; off by default). The prompt comes
 * from the stored row only — the caller supplies the customer's photo, never a prompt or a model. The row's style
 * reference pictures (params.refUrls) follow the photo as images 2, 3… (asked 2026-10-28, like the team's studio page).
 *
 * Env: CPA_API_KEY (CPA_BASE_URL) · CT_AI_STYLE_PROVIDER.
 */

import type { CtAiStyle } from "../../types";
import { CT_IMAGE_MODEL } from "../../lib/image-models";
import { CT_AI_STYLE_CLEAR_BG_LINE, aiStyleAspectLine, aiStylePromptWithName, normalizeAiStyleParams } from "../../lib/ai-style-models";
import { drawImage } from "../pack-images";
import { readImageInfo } from "../image-size";
import type { ProviderImage } from "./providers";
import { APIMART_MAX_REFS, drawApimart, takeApimart } from "./apimart";

type DrawStyle = (prompt: string, refs: string[], aspect: string, transparent: boolean) => Promise<{ data: Buffer; mime: string }>;

export const drawStyleOnCpa: DrawStyle = (prompt, refs, aspect, transparent) => drawImage(CT_IMAGE_MODEL, prompt, refs, aspect, "pad", transparent);

const drawStyle: DrawStyle = async (prompt, refs, aspect, transparent) => {
  if (refs.length <= APIMART_MAX_REFS && (await takeApimart())) {
    try {
      return await drawApimart(prompt, refs, aspect, transparent);
    } catch (e) {
      // A painted backdrop is the caller's to handle (drawn again on white), not a fault of the route.
      if (isNotTransparentError(e)) throw e;
      console.warn("[ct] apimart failed, drawing on cpa:", e instanceof Error ? e.message : String(e));
    }
  }
  return drawStyleOnCpa(prompt, refs, aspect, transparent);
};

const WHITE_BG = " Show only the subject, whole and centred, on a perfectly flat, solid pure white (#FFFFFF) background: no scenery, no shadow, no frame, no text.";
const CLEAR_BG = " Show only the subject, whole and centred, on a fully transparent background: no scenery, no shadow, no frame, no text.";

export function aiStylesConfigured(): boolean {
  return Boolean(process.env.CPA_API_KEY);
}

/** drawCpa refuses a picture asked transparent that came back with a painted backdrop (its own message). */
export function isNotTransparentError(e: unknown): boolean {
  return e instanceof Error && /nền trong suốt/.test(e.message);
}

/**
 * What the prompt says about the background:
 *   clear  transparent output (a cut-out, refused when the model paints a backdrop) — with the "Remove background"
 *          tick on, the user's own line (CT_AI_STYLE_CLEAR_BG_LINE) ends the prompt
 *   white  flat white, for the bg-remover to lift the subject out
 *   none   the prompt as written (tick off, zone cut-out off)
 */
export type StyleBackground = "clear" | "white" | "none";

/** `name`: the customer's typed name — put in for [NAME] in the prompt, else added as "Name: …" at the very end when the
 * style's tick asks for it (params.askName). `more`: a multi-photo zone's other photos (CtPhotoConfig.multi), sent after
 * `image` (`draw`: the route, tests only) — the customer's photos are images 1..N in upload order, the style's references after them. */
export async function runStyleModel(style: CtAiStyle, image: ProviderImage | null, bg: StyleBackground, name?: string, more: ProviderImage[] = [], draw: DrawStyle = drawStyle): Promise<ProviderImage> {
  const p = normalizeAiStyleParams(style.params);
  const info = image ? readImageInfo(image.data) : null;
  // A fixed ratio is said in the prompt (the image API picks its canvas from the prompt, not from `size`) and the
  // answer padded to it exactly (drawCpa fit "pad"), so the picture fits the artwork / print area it was made for.
  const aspect = p.aspect === "auto" ? (info ? `${info.width}:${info.height}` : "1:1") : p.aspect;
  // The browser already shrinks photos to ~1600 px: a data URI is fine as the reference (Node's fetch reads data: URLs).
  const toUri = (im: ProviderImage) => `data:${im.mime};base64,${im.data.toString("base64")}`;
  const uri = image ? toUri(image) : null;
  const photos = uri ? [uri, ...more.map(toUri)] : [];
  const n = photos.length;
  // Style reference pictures go after the photo (image 2, 3…); a prompt that does not number them gets the order said.
  // A name-only zone (CtPhotoConfig.input "name") sends no photo: the references are images 1, 2….
  const refs = p.refUrls;
  const numbered = /\bimage\s*1\b/i.test(style.prompt);
  // Several customer photos (multi-photo zone): always said, so the model knows which pictures are the customer's.
  const many = n > 1 ? `Images 1–${n} are the customer's photos (${n} photos, in upload order). ` : "";
  const refLine = !refs.length ? "" : `Image${refs.length > 1 ? `s ${n + 1}–${n + refs.length} are` : ` ${n + 1} is`} the style reference. `;
  const head =
    n > 1 ? many + refLine
    : !refs.length || numbered ? ""
    : uri ? `Image 1 is the customer's photo; ${refLine.charAt(0).toLowerCase()}${refLine.slice(1)}`
    : refLine;
  const body = style.prompt.trim();
  const tail =
    bg === "white" ? WHITE_BG
    : bg === "none" ? ""
    : !p.removeBackground ? CLEAR_BG
    : body.includes(CT_AI_STYLE_CLEAR_BG_LINE) ? ""
    : `\n\n${CT_AI_STYLE_CLEAR_BG_LINE}`;
  const shape = aiStyleAspectLine(p.aspect);
  const prompt = aiStylePromptWithName([head + body + tail, shape].filter(Boolean).join("\n\n"), p, name);
  const out = await draw(prompt, [...photos, ...refs], aspect, bg === "clear");
  return { data: out.data, mime: out.mime };
}
