/**
 * Studio 3D GPT relight prompts (server/studio-mockups.ts relight; shown and edited on the product page).
 *
 * Every Studio 3D picture is GPT redrawing the Blender frame as a real photo (chúa thượng 18/12/2026: «mọi đường 3D
 * dựng trên đó đều phải là AI dựng từ khung blender»). The fabric is told per product base: 4 learning rounds on 6
 * real jobs (out/so5/hoc, memory 2026-12-18_soc-ngang-anh-relight.md) — round 4 wins: even velvety pile, no embossed
 * swirls, print colours kept as rendered (a reference picture sent along darkened the print, so none is sent).
 * Order a try uses: its own prompt → the shot's relight_prompt → the base's fabric prompt → RELIGHT_PROMPT.
 */

const KEEP =
  "Turn it into a real professional interior photograph: natural soft daylight, realistic materials and soft shadows. " +
  "Keep the exact same framing, camera angle, furniture and the blanket's shape and position. ";
const KEEP_PRINT =
  "Do not redraw, change, move or recolour the printed design on the blanket: keep the print's colours, brightness and contrast exactly as in the render — do not darken, saturate or warm it.";
const PILE =
  "The printed face has a dense, very short, velvety pile: fine soft fibres visible evenly across the whole surface, a gentle satin-like sheen where light grazes it, " +
  "and slightly softened fuzzy edges inside the print, so it reads as soft fabric, not flat paper, plastic or a carved relief. " +
  "The pile is uniform and fine like velvet or a peach skin — no embossed, quilted, swirly or pebbled pattern pressed into the fabric. ";

/** Any base without its own fabric prompt (and a loose design tried with no product). */
export const RELIGHT_PROMPT =
  "This is a 3D render of a room with a printed blanket. Turn it into a real professional interior photograph: natural soft daylight, realistic fabric texture, materials and soft shadows. " +
  "Keep the exact same framing, camera angle, furniture and the blanket's shape and position. Do not redraw, change, move or recolour the printed design on the blanket.";

export const FABRIC_PROMPTS: Array<{ id: string; label: string; match: RegExp; prompt: string }> = [
  {
    id: "sherpa",
    label: "Fleece & Sherpa",
    match: /sherpa/i,
    prompt:
      "This is a 3D render of a room with a printed fleece and sherpa blanket. " + KEEP + KEEP_PRINT + "\n\n" +
      "Blanket material: a thick two-layer blanket — printed plush flannel fleece on the front, fluffy white sherpa (curly lamb-wool-like fleece) on the back. " + PILE +
      "Because of the sherpa layer the blanket is thick and puffy: folds are big, rounded and heavy, edges look padded. The border has a neatly folded and stitched hem. " +
      "Wherever the back or an edge shows, it is cream-white fluffy sherpa. The print stays sharp under the fibres.",
  },
  {
    id: "woven",
    label: "Woven",
    match: /woven/i,
    prompt:
      "This is a 3D render of a room with a woven blanket. " + KEEP +
      "Do not redraw, change or move the design on the blanket, and keep its colours and brightness as in the render.\n\n" +
      "Blanket material: a jacquard woven cotton throw. The design is woven in, so the whole surface shows a fine visible yarn weave: small raised threads in a tight grid, " +
      "a matte, tactile cotton look with no shine, and slightly stepped edges where colours meet; up close the yarns must be clearly visible as a woven grid, like a tapestry throw. " +
      "The blanket is fairly thick and drapes in soft heavy folds; the edges are finished with a woven selvage or short fringe. Keep the design's shapes and colours exactly as they are.",
  },
  {
    id: "fleece",
    label: "Fleece",
    match: /fleece/i,
    prompt:
      "This is a 3D render of a room with a printed fleece blanket. " + KEEP + KEEP_PRINT + "\n\n" +
      "Blanket material: a soft plush flannel fleece blanket (polyester microfleece), like a real printed fleece throw photographed up close. " + PILE +
      "Folds are thick, rounded and heavy, with soft highlights on top and soft shadows inside. The border has a neatly folded and stitched hem. " +
      "Where the back shows, it is the same thin flannel fleece. The print stays sharp under the fibres.",
  },
];

/** The relight prompt for a product base by its name (first match wins: sherpa before fleece), else RELIGHT_PROMPT. */
export function relightPromptFor(baseName?: string | null): { prompt: string; fabric: string | null } {
  const f = baseName ? FABRIC_PROMPTS.find((x) => x.match.test(baseName)) : undefined;
  return f ? { prompt: f.prompt, fabric: f.label } : { prompt: RELIGHT_PROMPT, fabric: null };
}

/** Is this one of the system prompts (general or a fabric one) — i.e. not a hand-written one. */
export function isSystemRelightPrompt(p: string): boolean {
  const t = p.trim();
  return t === RELIGHT_PROMPT || FABRIC_PROMPTS.some((x) => x.prompt === t);
}
