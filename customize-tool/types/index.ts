/**
 * Customize Tool — domain types.
 *
 * Vocabulary (kept identical in DB, API and UI):
 *
 *   CtProduct   one customizable product (the "big record"). Owns everything
 *               below through foreign keys.
 *   main asset  the base artwork the product is built on (ct_products.main_asset_id).
 *   region      a custom zone drawn on the main asset (rect / ellipse / polygon).
 *               kind "image" hosts sub objects, "text" takes customer text,
 *               "photo" takes a customer upload.
 *   sub asset   an object placed into an image region (e.g. "glasses").
 *   variant     a version of a sub asset (e.g. "black sunglasses"); parent_id
 *               points at the sub asset.
 *   composite   a flattened render of one combination, used as AI input for
 *               mockups.
 *   mockup      an AI-generated marketing image (often several products in one shot).
 *   rendition   an AI material version of a clipart (acrylic, glitter…): same
 *               silhouette and size, shown on the storefront instead of the flat art.
 *
 * Cliparts (main / sub / variant / rendition) live in the global LIBRARY when
 * product_id is NULL (migration 006): grouped by ct_clipart_categories and
 * reused by any product through region items and ct_product_mains.
 *
 * All geometry is in MAIN-ASSET PIXELS, so a design survives zooming/panning in
 * the editor and renders identically at any output scale.
 */

export type CtProductStatus = "draft" | "ready" | "archived";

export type CtAssetRole = "main" | "sub" | "variant" | "rendition" | "composite" | "mockup" | "reference";

/** Where a clipart came from (licensing: stock art needs its license noted). */
export type CtAssetSource = "upload" | "ai" | "stock";

export type CtRegionKind = "image" | "text" | "photo";

export type CtGenerationStatus = "pending" | "succeeded" | "failed";

export type CtAiProviderId = "gemini" | "openai";

/** Provider recorded on ct_generations rows: editor providers + the ComfyUI studio. */
export type CtGenerationProvider = CtAiProviderId | "comfy";

/**
 * How a group of options is shown to the customer:
 *   image     tiles with the option picture (dumpling colours, glasses)
 *   swatch    colour dots (asset.meta.swatch), falling back to the picture
 *   button    text chips (GLITTER / NO GLITTER)
 *   dropdown  a select (Choose Quote, Choose State)
 */
export type CtOptionDisplay = "image" | "swatch" | "button" | "dropdown";

// ---------------------------------------------------------------------------
// Geometry
// ---------------------------------------------------------------------------

export interface CtPoint {
  x: number;
  y: number;
}

export interface CtRectShape {
  type: "rect";
  x: number;
  y: number;
  w: number;
  h: number;
  /** Corner radius in px. */
  radius: number;
}

export interface CtEllipseShape {
  type: "ellipse";
  cx: number;
  cy: number;
  rx: number;
  ry: number;
}

export interface CtPolygonShape {
  type: "polygon";
  points: CtPoint[];
}

export type CtShape = CtRectShape | CtEllipseShape | CtPolygonShape;

export interface CtBounds {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Where an item sits inside its region. Relative to the region's bounding box
 * so resizing a region carries its content along:
 *   offsetX/offsetY  centre offset as a fraction of bbox w/h (0 = centred)
 *   scale            1 = "contain" fit into the bbox
 *   rotation         degrees
 */
export interface CtTransform {
  offsetX: number;
  offsetY: number;
  scale: number;
  rotation: number;
}

// ---------------------------------------------------------------------------
// Region config (per kind)
// ---------------------------------------------------------------------------

export type CtTextAlign = "left" | "center" | "right";

/** CtTextConfig.colorBy: the image layer whose option picks the colour, option asset id → hex colour. */
export interface CtTextColorBy {
  regionId: string;
  colors: Record<string, string>;
}

export interface CtTextConfig {
  label: string;
  placeholder: string;
  defaultText: string;
  maxChars: number;
  fontFamily: string;
  fontWeight: number;
  /** A font file (TTF / OTF on our storage) for a family that is not a Google font — an imported set's own font. The
   * editor, the store and the print load it under `fontFamily`. */
  fontUrl?: string;
  /** Font size in main-asset px; auto-shrinks to fit the region width. */
  fontSize: number;
  color: string;
  strokeColor: string;
  strokeWidth: number;
  align: CtTextAlign;
  letterSpacing: number;
  /** -100..100 — bends the baseline into an arc; 0 = straight. */
  curve: number;
  /** With a curve: the arc's radius as a share of the zone's width — the letters follow THAT circle whatever the text's
   * length (a name on a hat's brim follows the brim, server/char/product.ts brimArc); only the sign of `curve` counts
   * then. Absent: the radius follows the text (|curve| = the sweep, 100 = half a circle). */
  arcRadius?: number;
  /** With a curve: the arc turned by this many degrees (clockwise) about the zone's centre — a brim on a tilted head. */
  arcTilt?: number;
  uppercase: boolean;
  /**
   * The text's colour follows another layer's option (asked 2026-11-05: pick the red "1st Christmas" → the name
   * turns red too): while that image layer shows option X, the text is drawn in colors[X]. An option with no colour
   * here keeps `color`. Applied by every renderer (lib/design.ts textColorFromOption).
   */
  colorBy?: CtTextColorBy;
  /** Preset texts (mode "list"): the customer picks one from a dropdown. */
  choices: string[];
  /**
   * What the customer does with the zone:
   *   input    types the text (defaultText as a start)            — the usual
   *   fixed    nothing: defaultText is drawn as designed (no field)
   *   list     picks one of `choices`
   *   options  picks one of the zone's options (CtRegionConfig.options, swatches / buttons); each option draws its
   *            own text (`value`) and lettering and may open child zones (text / custom layer / photo upload)
   * Absent (older zones) = "list" when there are choices, else "input".
   */
  mode?: CtTextMode;
  /** Mode "input": what the customer types — free text, or a date the field formats as dd/mm/yyyy. Absent = "text". */
  format?: CtTextFormat;
}

export type CtTextMode = "input" | "fixed" | "list" | "options";
export type CtTextFormat = "text" | "date";

/**
 * Free (no-AI) photo styles. "original" keeps the photo; "pixel" is a local
 * canvas filter. lib/photo-styles.ts has the catalog.
 */
export type CtPhotoStyleId = "original" | "pixel" | "face" | "face_bw" | "face_sepia" | "face_vivid" | "face_warm";

/**
 * Which kind of styles a photo zone offers — the inspector's tabs. Families never mix:
 *   free  no-AI filters ("original", "pixel"), customer picks
 *   ai    one or more AI styles (each with a demo picture), customer picks
 *   face  face-detect crop + colour filter ("face*"), customer picks
 */
export type CtPhotoMode = "free" | "ai" | "face";

/** An AI style from the global library (ct_ai_styles), as a zone offers it: "ai:<uuid>". */
export type CtAiStyleRef = `ai:${string}`;

/** Any style a photo zone can offer. */
export type CtPhotoStyleRef = CtPhotoStyleId | CtAiStyleRef;

/** The model an AI style runs on: always the team's image model (lib/image-models CT_IMAGE_MODEL, asked 2026-10-12 /
 * 2026-10-15 — no fal, no Nano Banana, no picker). Older rows' fal ids read as it. */
export type CtAiStyleModelId = "cpa:gpt-image-2.5";

/** Output shape of an AI style (lib/ai-style-models CT_AI_STYLE_ASPECTS): "auto" = the photo's own shape. */
export type CtAiStyleAspect = "1:1" | "auto" | "3:2" | "2:3" | "4:3" | "3:4" | "5:4" | "4:5" | "16:9" | "9:16" | "2:1" | "1:2" | "21:9" | "3:1";

export interface CtAiStyleParams {
  /** Output shape: square, follow the photo, or a fixed ratio (asked 2026-11-11: 3:2, 16:9, 2:1… so the picture fits
   * the artwork / print file it goes in). The ratio is said in the prompt and the answer padded to it exactly. */
  aspect: CtAiStyleAspect;
  /** The customer types a name in the photo dialog; it goes at the end of the prompt as "Name: …" (nothing when
   * left empty) — a name on the elf hat (asked 2026-11-11, like the team's studio tick). A prompt with [NAME] asks for
   * the name whatever this says, and gets it in that place instead (lib/ai-style-models aiStyleAsksName). */
  askName: boolean;
  /** "Remove background" tick (on by default): CT_AI_STYLE_CLEAR_BG_LINE is added at the end of the prompt and the
   * subject is cut out even if the zone's cut-out is off (the bg-remover runs when the model hands back an opaque
   * picture). Off = the prompt runs as written, nothing said about the background. */
  removeBackground: boolean;
  /** The style run on a sample photo — the picture the editor and the customer pick the style by ("" = none yet). */
  demoUrl: string;
  /** Uploaded option thumbnail (asked 2026-11-10): shown on the customer's style tile instead of the demo ("" = use the demo). */
  thumbUrl: string;
  /** The sample photo that demo was made from. */
  demoSourceUrl: string;
  /** Style reference pictures sent after the customer's photo (image 2, 3…; ≤ 4) — like a studio prompt "Image 1 is
   * the customer's photo, image 2 is the style reference". */
  refUrls: string[];
  /** The bộ ảnh khách the style was made for ("" = a library style): listed with that set, run like any other. */
  setId: string;
}

/** A row of ct_ai_styles, as the editor sees it. Never sent to the storefront. */
export interface CtAiStyle {
  id: string;
  user_id: string | null;
  name: string;
  prompt: string;
  model: CtAiStyleModelId;
  params: CtAiStyleParams;
  sort_order: number;
  created_at: string;
  updated_at: string;
  /** Owner's nickname / email; "Built-in" for user_id NULL. */
  owner: string;
  /** The signed-in user may edit / delete it (owner or admin). */
  can_edit: boolean;
}

export interface CtAiStyleBody {
  name: string;
  prompt: string;
  model: CtAiStyleModelId;
  params: CtAiStyleParams;
}

/** What the published template says about an AI style: its name and demo picture (prompt/model stay on the server). */
export interface CtPublicAiStyle {
  ref: CtAiStyleRef;
  name: string;
  /** The style's demo picture (params.demoUrl), shown on the customer's style tile. */
  demoUrl?: string;
  /** aiStyleAsksName: the photo dialog asks the customer's name (sent with the photo). */
  askName?: boolean;
}

/**
 * The photo's own frame inside a photo zone. The zone's shape stays the mask;
 * this frame is where the customer's photo is fitted — moved, resized (any
 * aspect) and turned freely without deforming the zone. Centre offset and size
 * are fractions of the zone's bounding box; `rotation` (degrees, clockwise) is
 * the zone's tilt: a helmet set at an angle → Face photos, which come back
 * upright, are turned to match.
 *
 * `auto` (Face zones by default): the numbers are ignored and the frame is
 * worked out per photo (lib/geometry.ts autoPhotoFrame) — turned by the
 * zone's tilt, centred on the circle that encloses the zone's outline, the
 * photo (the trimmed face, upright) contain-fitted into that circle's square
 * grown 15 % on every side so the rounded face covers the whole zone, plus a
 * small margin around the photo. Moving the frame by hand turns `auto` off
 * with the frame as it was.
 *
 * Per main version: a version with its own layout keeps its own frame
 * (CtRegionOverride.frame) — a helmet that sits elsewhere tilts elsewhere.
 */
export interface CtPhotoFrame {
  offsetX: number;
  offsetY: number;
  scaleX: number;
  scaleY: number;
  rotation: number;
  auto: boolean;
  /**
   * The ZONE's tilt (degrees, clockwise) that an auto frame turns by; null =
   * read from the outline (lib/geometry.ts orientedBox — a quad drawn on a
   * tilted helmet). Face photos come back upright (eye line level), so this is
   * the angle the face ends up at.
   */
  tilt: number | null;
  /** Empty margin inside the frame around the photo, as a fraction of the frame's shorter side (0 = the photo touches the frame). */
  padding: number;
  /**
   * Auto frame for a face hole (a face zone UNDER the body, from a bộ nhân vật): the cut head as wide as the hole,
   * its chin on the hole's bottom, the hair going up under the hat (lib/geometry.ts headPhotoFrame) — instead of the
   * whole photo contained in the zone's circle, which left a tall head ~60 % of the hole's width.
   */
  head?: boolean;
  /**
   * The zone has a child frame (a sub-layer under it in Layers). Off — deleted
   * from there — the photo simply fits the zone's box, upright; the zone stays.
   */
  enabled: boolean;
}

/** The customer's name for an AI style that writes it ([NAME] in the prompt / the style's tick): the field on the
 * product form above the photo upload (asked 2026-11-11: label + placeholder + length + required set per zone). */
export interface CtPhotoNameConfig {
  label: string;
  placeholder: string;
  maxChars: number;
  /** The customer must type a name before adding to cart. */
  required: boolean;
}

/**
 * What the customer gives a photo zone (asked 2026-11-17): "photo" = they upload a photo (default); "name" = they only
 * type a name and the zone's AI style draws it (its prompt + reference pictures, [NAME] / the name tick) — no upload,
 * e.g. a name lettered in the artwork's own style.
 */
export type CtPhotoInput = "photo" | "name";

export interface CtPhotoConfig {
  label: string;
  /** Absent = "photo". */
  input?: CtPhotoInput;
  /** The name field (only shown while one of the zone's styles asks a name); absent = defaults (lib/photo-name). */
  name?: CtPhotoNameConfig;
  fit: "cover" | "contain";
  /** Customer must upload before adding to cart. */
  required: boolean;
  /** Styles offered to the customer (free ids and "ai:<id>"), in picker order. One entry = no picker, that style is applied. */
  styles: CtPhotoStyleRef[];
  /** Pre-selected style (must be in `styles`). */
  defaultStyle: CtPhotoStyleRef;
  /** Label above the style picker ("Choose Style"). */
  styleLabel: string;
  /** The tab the editor picked; absent = none yet (the test upload asks for one). Inferred from `styles` for older zones. */
  mode?: CtPhotoMode;
  /** Where the photo goes inside the zone (identity = the zone's box, upright). */
  frame: CtPhotoFrame;
  /** Cut the subject out of its background (pet / person), then trim to it. */
  cutout: boolean;
  /**
   * With cutout: where the photo frame crops the subject (a body cut off at the
   * bottom), fade it out softly instead of ending in a straight line, so it
   * blends into the product artwork.
   */
  fadeCrop: boolean;
  /**
   * A sample of what a customer's photo becomes (a bộ ảnh khách: the pet of the master, alone, in the style): shown
   * in the zone until the customer uploads theirs — the editor, the storefront preview, the mockups. Never printed
   * for an order (the zone is required).
   */
  sampleUrl?: string;
  /**
   * Several photos in this ONE zone (asked 2026-12-01, Trang / Caridora: "khách up 1 ảnh hay nhiều ảnh cũng được"): the
   * customer adds as many photos as they like (up to `maxPhotos`, never more than CT_PHOTO_MULTI_MAX) and the zone's AI
   * style gets them all at once — images 1..N in upload order, the style's reference pictures after — and draws ONE
   * picture. AI styles only (a free / face zone ignores it). Every upload's link goes on the order line.
   */
  multi?: boolean;
  /** With `multi`: most photos a customer may add (absent / 0 = CT_PHOTO_MULTI_MAX). */
  maxPhotos?: number;
  /**
   * With `multi` (asked 2026-12-02): the customer must add EXACTLY maxPhotos photos — fewer = an English warning, no
   * drawing, no Apply / Add to cart. Off = 1..maxPhotos, the style's prompt handles any count.
   */
  exactPhotos?: boolean;
  /**
   * The cropped-edge fade turned OFF for this zone (asked 2026-12-01, Caridora: a 9-cell grid fills the whole zone and
   * the fade ate the top row's hair and the bottom row's shirts). `fadeCrop` is worked out from it (lib/design.ts) —
   * absent = the fade stays on, as every zone had. Inspector tick, API POST products/:id/photo-fade, MCP set_photo_fade.
   */
  noFade?: boolean;
}

/** Most customer photos one multi-photo zone takes: the image model reads ≤ 17 pictures, the style's ≤ 4 refs included. */
export const CT_PHOTO_MULTI_MAX = 12;

/**
 * An image ("Object") zone holds one or more GROUPS. A group is one placed sub
 * asset (a ct_region_items row): its options are the sub itself followed by
 * its variants, and they all share the item's transform. With two groups the
 * customer first picks the group ("Choose Style": Glitter / No Glitter), then
 * the option inside it ("Choose Dumpling"); switching group keeps the option
 * position, so "blue glitter" becomes "blue no-glitter".
 */
export interface CtImageConfig {
  /** Label above the options ("Choose Dumpling"). */
  label: string;
  display: CtOptionDisplay;
  /** Label above the groups; only shown when the zone has 2+ groups ("Choose Style"). */
  groupLabel: string;
  groupDisplay: CtOptionDisplay;
  /** itemId -> customer-facing group name (defaults to the sub asset's name). */
  groupNames: Record<string, string>;
  /** Options not offered to customers (e.g. an AI base image). */
  hiddenAssetIds: string[];
  /**
   * Library pictures offered inside a group that are not the gốc's own đa sắc (a đa sắc of a vật liệu version):
   * picture id -> the group's sub asset id. The product reads them as variants of that sub.
   */
  extraOptions: Record<string, string>;
  /** The option customers see first (clicked in the inspector); null / no longer offered = the first group's first option. */
  defaultAssetId: string | null;
  /** Storefront may show "None" for this region. */
  allowNone: boolean;
  /** With allowNone: the customer starts on "None" (glasses: NO first — asked 2026-10-18). */
  defaultNone?: boolean;
  /**
   * Linked layer (server/mcp/layer-rules.ts §6): this layer is not a customer choice — it shows the option at the
   * same group / option position as layer `follows` shows (the back half of a hairstyle follows the front half).
   * Its groups must mirror the leader's: same names, same counts, same order.
   */
  follows?: string;
  /** Its option pictures show the layers that follow it drawn in (an imported hair × hat — the file is a sliver). */
  thumbFollowers?: boolean;
}

export interface CtRegionConfig {
  /**
   * Hide whatever falls outside the zone outline. Off lets e.g. a hat overflow
   * its anchor zone; on keeps a customer photo inside a round frame.
   */
  clip: boolean;
  /**
   * Layer above the main artwork (true) or behind it (false). Behind only
   * shows through transparent parts of the main image — a photo seen through
   * a frame's cut-out window.
   */
  aboveMain: boolean;
  /**
   * The main version this layer belongs to: every version has its own set of
   * layers (a new version starts empty). Absent = shown on every version
   * (layers made before versions had their own — the editor splits them on load).
   */
  mainId?: string;
  image: CtImageConfig;
  text: CtTextConfig;
  photo: CtPhotoConfig;
  /** Text / photo zones: sub-options the customer picks in a second row ("Thêm option con", like a main version's). */
  options: CtZoneOptions;
  /** A child zone: only there while its parent shows one option (CtZoneParent). */
  parent?: CtZoneParent;
  /**
   * Custom layers: this layer's outline is the product's fixed shape (a round ornament, a pair of trousers) — the
   * "khuôn vật liệu". The print file is cut to it, and a vật liệu made "theo khuôn" is the clipart cut to it (minus
   * `cuts`) — every clipart of the khuôn gives a vật liệu of exactly the same size. One per version.
   */
  materialFrame?: boolean;
  /** Khuôn vật liệu: parts cut out of the piece (a hanging hole), artboard px. */
  cuts?: CtShape[];
  /**
   * Khuôn vật liệu drawn as a picture (a khuôn in face, types/print.ts CtPrintFace): alpha = printed, artboard size.
   * When set it is what the print file is cut to (the shape is then the whole artboard).
   */
  maskUrl?: string | null;
  /** Its cut line + safe zone, drawn over the canvas in the editor (artboard size, transparent). */
  guideUrl?: string | null;
  /**
   * Image layer that FILLS its outline instead of placing a picture in it (types/print.ts): a pattern repeated over
   * a pair of trousers' legs, a background covering the whole piece. `zone`: the khuôn in zone it follows — each
   * size of the piece draws it in that size's zone.
   */
  fill?: CtFillConfig;
  /**
   * Drawn in the print file only, never on the product photo (mockup): the background the photo already shows —
   * each of its options shows its own mockup (CtProductConfig.mockupsByOption).
   */
  printOnly?: boolean;
  /**
   * Shown on the preview / product photo only, never in the print file (asked 2026-11-07, Teeinblue's "Preview
   * (preview only)" group): a decoration that sells the look — a preview-only blank scene, a sample text, a shadow.
   */
  previewOnly?: boolean;
  /**
   * A base whose khuôn is sewn pieces (lib/assembly overflowFolds): what of this layer reaches above the sheet's top
   * cut line is printed again lower on the sheet — unless this is set (Layer › "Phần tràn lên trên mép khuôn" off).
   */
  noHood?: boolean;
  /**
   * A layer of a bộ nhân vật v2 dropped from the library (asked 2026-10-29): the set's layers land together, pixel
   * for pixel as the set built them, and are listed as ONE "bộ" layer with its own layers under it.
   */
  charSet?: CtRegionCharSet;
}

export interface CtRegionCharSet {
  /** The bộ nhân vật (char project). */
  projectId: string;
  name: string;
}

/** How a fill layer covers its outline. */
export interface CtFillConfig {
  /** tile: the picture repeated, `tile` px wide · cover: one picture covering the outline (cropped). */
  mode: "tile" | "cover";
  /** Tile width in canvas px (tile mode). */
  tile: number;
  /** The khuôn in zone this layer fills (types/print.ts CtPrintZone.id). */
  zone?: string;
}

/**
 * Sub-options of a customer zone (text or photo), the way a main version has its own ("Thêm option"): the zone
 * itself is the first choice (`baseName`), then `list`. A choice changes how the zone looks, not what the customer
 * types / uploads: a text option its lettering (font, colours…), a photo option its frame's shape (circle / heart).
 * Empty `list` = no second row.
 */
export interface CtZoneOptions {
  /** Label above the row ("Choose color"). */
  label: string;
  display: CtOptionDisplay;
  /** The zone's own look, offered first ("Gold"). */
  baseName: string;
  /** Swatch of the zone's own look (display "swatch"). */
  baseSwatch?: string;
  /** Text mode "options": what the zone's own option draws (default: baseName). */
  baseValue?: string;
  list: CtZoneOption[];
}

/** Option id of a zone's own look (its first choice) in CtZoneParent.optionId. */
export const CT_BASE_OPTION = "base";

/**
 * A child zone ("option con" of an option): drawn and asked only while its parent zone shows that option — a text
 * zone's option (or its own look, CT_BASE_OPTION), or a custom layer's picture (asset id). Children nest: a child
 * can have children of its own.
 */
export interface CtZoneParent {
  regionId: string;
  optionId: string;
}

/** Lettering a text sub-option overrides (the rest — label, choices, max chars — stays the zone's). */
export type CtZoneTextStyle = Partial<
  Pick<CtTextConfig, "fontFamily" | "fontWeight" | "fontSize" | "color" | "strokeColor" | "strokeWidth" | "letterSpacing" | "curve" | "uppercase" | "align">
>;

export interface CtZoneOption {
  id: string;
  name: string;
  swatch?: string;
  /** Text zones: lettering of this option. */
  text?: CtZoneTextStyle;
  /** Photo (or text) zones: the zone's outline for this option, main px. */
  shape?: CtShape;
  /** Text mode "options": the text this option draws (default: its name; "" = nothing). */
  value?: string;
}

// ---------------------------------------------------------------------------
// DB rows
// ---------------------------------------------------------------------------

export interface CtAsset {
  id: string;
  user_id: string;
  /** NULL = library clipart (shared by every product). */
  product_id: string | null;
  role: CtAssetRole;
  parent_id: string | null;
  generation_id: string | null;
  name: string;
  url: string;
  storage_path: string;
  width: number;
  height: number;
  mime: string;
  meta: CtAssetMeta;
  sort_order: number;
  created_at: string;
  /** Library category (migration 006); null for product-only assets. */
  category_id: string | null;
  /** The clipart's own description / prompt. */
  spec: string;
  tags: string[];
  source: CtAssetSource;
  license: string;
}

export interface CtCharFileFx {
  flip?: boolean;
  part?: "hat" | "rest";
  /** server/char/behind.ts: the file inside ("in", the back layer) or outside ("out") this mask (unflipped url). */
  behind?: { url: string; keep: "in" | "out" };
}

export interface CtAssetMeta {
  /** A product's canvas made from a khuôn in (server/print-products.ts): a transparent sheet. */
  printSheet?: boolean;
  /** A Studio 3D trial picture put into Mockups (server/studio-mockups.ts adoptTrial): the trial url it came from + its job — used to find it again (no duplicate while it still exists). */
  trial_src?: string;
  trial_job?: string;
  /** A library artwork (saved from a product): what it was made of, to open / reuse it. */
  artwork?: CtArtworkMeta;
  /** For composites: which variant/text was chosen per region. */
  selection?: CtSelection;
  /** Colour shown when the option group uses the "swatch" display. */
  swatch?: string;
  /** Asset this one was derived from by an editor tool (e.g. background removal). */
  derivedFrom?: string;
  /** Copied from a bộ nhân vật layer file (ct_char_images id): replaced when that file is fixed. */
  charLayerId?: string;
  /** How the product made it from that file (a pose set's file in its parent's product): flopped (the pose placed on
   * the other side) and / or only the hat or the rest of a headwear outfit. Applied again when the file is fixed. */
  charFx?: CtCharFileFx;
  note?: string;
  /** Renditions: the material preset it was rendered with. */
  material?: string;
  /** Renditions: the material version it is ("có dây"); absent = the base version. */
  materialVersion?: string;
  /**
   * Renditions drawn on a larger canvas than their clipart (the acrylic plate, a cord reach outside it): the
   * extra room on each side as a fraction of the clipart's width (x) / height (y). The clipart's own pixels sit
   * exactly at (pad.x·w, pad.y·h) inside it.
   */
  pad?: CtRenditionPad;
  /**
   * Renditions made "theo khuôn": the clipart cut to a product's khuôn vật liệu (CtRegionConfig.materialFrame) —
   * used by that product only, drawn over the khuôn's box (pad around it) instead of the clipart's frame.
   */
  frame?: CtRenditionFrame;
  /** AI-made set members / renditions: silhouette match against the parent (1 = identical). */
  iou?: number;
  /** Set members: how it was made from its origin (the variant line) — a fixed origin remakes it the same way. */
  variant?: CtAssetVariantLine;
  /** Tổ hợp (mockup made in the editor): the scene it was rendered from — open it again, or put it in a set. */
  scene?: CtPackSlide;
  /** Main versions in the template: the flat clipart for the option swatch (url may be the material version). */
  thumb?: string;
  /**
   * A picture recoloured with "Sửa nhanh → Đổi màu": the picture it had before the first recolour (its file is kept),
   * so "Màu gốc" can bring it back. null = cleared.
   */
  colorSource?: CtColorSource | null;
}

/**
 * A finished design saved into the product's folder (server/artworks.ts): one per version, updated when the design is
 * saved — or an extra one saved by hand ("Lưu thành artwork mới", no version).
 */
export interface CtArtworkMeta {
  productId: string;
  selection: CtSelection;
  templateId: string | null;
  /** The main version it is the artwork of; absent = an extra one. */
  versionId?: string;
  /** What it was rendered from (layers + content): the same again = not uploaded again. */
  hash?: string;
}

/** What a library category shows: its cliparts, or the finished artworks saved into it. */
export type CtLibraryShelf = "clipart" | "artwork";

/** GET products/:id/artworks — the product's folder and the artworks in it. */
export interface CtProductArtworks {
  category: CtClipartCategory | null;
  artworks: CtAsset[];
}

export interface CtColorSource {
  url: string;
  /** Its variant line back then (a đa sắc). */
  variant?: CtAssetVariantLine;
}

export interface CtRenditionPad {
  x: number;
  y: number;
}

export interface CtRenditionFrame {
  productId: string;
  /** The khuôn layer it was cut to. */
  regionId: string;
  /** The khuôn's box on the artboard when it was made (artboard px) — used if the layer is gone. */
  box: CtBounds;
}

/**
 * A clipart cut to a khuôn vật liệu, for FP_FrameClipart: the output canvas (w × h px), where the clipart lands
 * on it (its version frame, turned about its centre), the khuôn outline and the parts cut out — all canvas px.
 * Same khuôn = same canvas, whichever clipart.
 */
export interface CtFrameCut {
  w: number;
  h: number;
  art: CtMainFrame;
  clip: [number, number][];
  cuts: [number, number][][];
}

export interface CtAssetVariantLine {
  /** "#rrggbb" / colour name (recolour) or the change for the AI. */
  text: string;
  /** Omitted = auto (a colour → recolour, else AI). */
  mode?: "recolor" | "ai";
}

export interface CtRegion {
  id: string;
  product_id: string;
  name: string;
  kind: CtRegionKind;
  shape: CtShape;
  config: CtRegionConfig;
  sort_order: number;
}

export interface CtRegionItem {
  id: string;
  region_id: string;
  /** A sub asset. Its variants are the choices a customer sees. */
  asset_id: string;
  transform: CtTransform;
  is_default: boolean;
  sort_order: number;
}

/**
 * The main object can itself be an option: every main asset is a VERSION
 * (colour of the plate, material of the ornament). The customer picks one and
 * the zones are drawn on top of it, so versions should share the default
 * main's pixel size (a mismatched one is stretched onto it).
 */
export interface CtMainOptionConfig {
  enabled: boolean;
  label: string;
  display: CtOptionDisplay;
  /**
   * Sub-options of a version ("Thêm option"): other pictures of it (đa sắc) the customer picks in a second row
   * once the version is chosen — the version itself first, then these. They share the version's layers and
   * config; only the picture changes. In the bundle / template they read as role "variant", parent = the version.
   */
  subOptions: CtMainSubOptions[];
}

export interface CtMainSubOptions {
  /** The version (main asset id). */
  mainId: string;
  /** Library cliparts, in picker order (the version itself is not listed). */
  ids: string[];
}

/**
 * LEGACY — every main version now has its own layers (CtRegionConfig.mainId);
 * the editor turns these overrides into per-version copies on load. Still
 * read for templates published before that.
 *
 * Per-main-version layout: a main version ("1 person", "2 people", or a car
 * whose helmet sits elsewhere) can move / reshape / hide zones and move the
 * objects inside them. Anything not overridden inherits the base layout (the
 * zones as drawn). Keyed by zone / item id.
 */
export interface CtRegionOverride {
  shape?: CtShape;
  /** Photo zones: this version's own child frame (position, size, tilt) — CtPhotoConfig.frame. */
  frame?: CtPhotoFrame;
  /** Zone not used by this version: not drawn, not in the customer form. */
  hidden?: boolean;
}

export interface CtMainLayout {
  regions: Record<string, CtRegionOverride>;
  items: Record<string, CtTransform>;
  /**
   * The version's own picture as a frame on the artboard (the edit canvas = the default main's size, never
   * resized): moved / resized / turned like a layer. Absent = it fills the artboard.
   */
  frame?: CtMainFrame;
}

/** Box of a main version's picture on the artboard, artboard px; rotation in degrees (clockwise) about its centre. */
export interface CtMainFrame {
  x: number;
  y: number;
  w: number;
  h: number;
  rotation: number;
}

/**
 * The physical product the design is printed on (lib/materials.ts) — drives
 * the print files (services/material-render: print.png, white ink, cut.svg).
 * The LOOK of a material is a rendition picture of each clipart (uploaded in
 * /library), not simulated here.
 *   none            flat artwork, as designed
 *   acrylic_white   cut acrylic with a white backing (car visor clip, standee)
 *   acrylic_clear   clear acrylic — the scene shows through the plate border
 *   ceramic_gloss   glazed porcelain (round ornament) — glossy highlight
 *   ceramic_matte   unglazed / matte porcelain
 *   aluminum        printed metal sheet
 *   wood            printed / engraved wood
 */
export type CtMaterialId = "none" | "acrylic_white" | "acrylic_clear" | "glass_clear" | "ceramic_gloss" | "ceramic_matte" | "aluminum" | "wood";

/**
 * Where the plate outline comes from:
 *   contour  cut along the design's own silhouette + a border (acrylic cut-to-shape)
 *   main     the main asset IS the blank (white ceramic disk): its alpha is the plate,
 *            and every layer is printed onto it (clipped to it)
 */
export type CtMaterialShape = "contour" | "main";

/**
 * What the storefront shows:
 *   flat       the cliparts as drawn
 *   rendition  each clipart's AI material version (library "rendition", same
 *              silhouette + size) where one exists — acrylic / glitter look.
 * Print files always use the flat art.
 */
export type CtMaterialDisplay = "flat" | "rendition";

export interface CtMaterialConfig {
  id: CtMaterialId;
  shape: CtMaterialShape;
  /** Physical width of the main artwork, mm — converts the mm settings below to pixels. */
  widthMm: number;
  /** contour: margin of plate around the design, mm. */
  borderMm: number;
  /** Plate thickness, mm (acrylic 3 mm; 0 = none) — goes into the print meta. */
  thicknessMm: number;
  display: CtMaterialDisplay;
  /**
   * display "rendition": cliparts drawn FLAT anyway — their material version is switched off for this
   * product (the library card's "vật liệu" toggle when the clipart was dragged in).
   */
  flatIds: string[];
  /**
   * display "rendition": which material version the product shows ("có dây"; "" = the base version). A clipart
   * without that version shows its base one.
   */
  version: string;
}

export interface CtProductConfig {
  main: CtMainOptionConfig;
  /** Storefront / editor display: a background photo with the design placed on it. */
  scene: CtProductScene;
  /** Main asset id -> its own layout (absent = uses the base layout). */
  layouts: Record<string, CtMainLayout>;
  material: CtMaterialConfig;
  /**
   * The design's own content (Thiết kế tab): what is chosen / typed / uploaded
   * in every version's layers — photos as stored URLs. The Tổ hợp frames draw
   * it, so a version dragged in is the finished artwork. Never published: the
   * storefront template leaves it out (customers bring their own).
   */
  samples: CtSelection;
  /** "Mockup edit" (Tổ hợp tab): the storefront canvas shows this scene with the live design in its product frames. */
  mockupEdit: CtMockupEdit | null;
  /** The khuôn in the product was made on (a copy, types/print.ts); null = a product drawn on its own picture. */
  print: CtProductPrint | null;
  /**
   * The product photo per option of a print-only layer (a background colour): layer id → option asset id → scene.
   * The storefront shows that photo with the design (minus print-only layers) placed on it.
   */
  mockupsByOption: Record<string, Record<string, CtProductScene>>;
  /** Product photos that recolour named zones (clothes): see CtZoneMockup. */
  zoneMockups: CtZoneMockup[];
  /**
   * The fulfiller's template of the product (asked 2026-11-04), uploaded on the File in tab: laid over the print file
   * at the print file's size to check where things fall — shown / hidden there, never printed. null = none (the khuôn
   * in's own guide sheet is offered instead when the product has one).
   */
  printGuide: CtPrintGuide | null;
  /**
   * Silhouette in the print file (asked 2026-11-05, like Teeinblue's acrylic artworks): the sheet's outer shape in
   * solid black above the print, one file twice as tall (Merchize acrylic layout). null = plain print file.
   */
  printSilhouette: CtPrintSilhouette | null;
  /**
   * Artwork side (asked 2026-11-06): every "Lưu artwork" of a product that is not linked to another artwork bumps
   * this number — products made from it compare their link's revision with it ("Có bản artwork mới").
   */
  artworkRevision: number;
  /**
   * Product side: this product was made from another product's artwork and holds a snapshot of its design (layers,
   * options, versions, khuôn, print settings). Editing the artwork never changes it; "Cập nhật artwork" takes the
   * artwork's current design again (one product, or many at once). null = the product is its own artwork.
   */
  artworkLink: CtArtworkLink | null;
  /**
   * Product side (2026-11-08, like Teeinblue's "Locate artwork"): where the artwork sits in its base's khuôn — the
   * khuôn is laid on the artwork canvas contain-fitted, then this moves / scales it. Default = { scale 1, x 0, y 0 }.
   */
  placement: CtBasePlacement;
  /** Product side: the id of the khuôn layer its base put into it (lib/base-fit) — replaced when the base changes. */
  baseFrameId: string | null;
  /**
   * Product side (2026-11-17, deploy page "Vị trí trên ảnh xem trước"): this product's own place of the khuôn's sheet on
   * its preview photo, used instead of the base's box while the photo is `url`. Preview only (store, Xem trước, front
   * mockups) — the print file never reads it. Written by the server only (POST products/:id/preview-box). null = the
   * base's box.
   */
  previewBox: CtPreviewBox | null;
  /**
   * The phôi AI of each version, per base (2026-11-08, asked: "preview của khách thì dùng ảnh AI gen phôi preview"): a
   * photo of the version's fixed parts made into the real piece (a clear acrylic cut along it, hanging on the base's
   * background) — the customer's picks and texts are laid on it live. Preview only: the print file never uses it.
   * Written by the server only (POST products/:id/version-phoi); a design save keeps the stored list.
   */
  versionPhoi: CtVersionPhoi[];
  /** The base this config is laid on (lib/base-fit withBase): which `versionPhoi` the preview uses. null = none. */
  viewBaseId: string | null;
  /** The base's sewn pieces on this canvas (set by withBase): the preview is sewn from the sheet; null = none. */
  assembly: CtPrintAssembly | null;
  /**
   * "Phôi AI có ảnh khách" (asked 2026-11-10, a tick on the deploy page, OFF by default): after the AI style the
   * server draws the version's phôi again WITH the customer's photo (server/photo-tasks.ts, ~1 min more). Off = the
   * styled photo is laid on the version's phôi in the browser (faster, less real). Set only by deploy.
   */
  customerPhoi: boolean;
  /**
   * "Popup nhiều ảnh" (asked 2026-11-26, the 11-photo blanket): every AI photo slot of the product in ONE popup on the
   * store — the live preview left, the slots right, each slot's AI task running in parallel (storefront/multi-photo.ts).
   * Off (default) = one photo dialog per slot, as before. Set by POST products/:id/multi-photo (Deploy page, MCP set_multi_photo).
   */
  multiPhoto: boolean;
  /**
   * The product's own mockup prompts, one block = one AI photo (asked 2026-11-23: "mỗi prompt 1 khối, up ảnh tham chiếu
   * riêng lên từng khối"): its prompt and the reference pictures sent with THAT prompt only. [] = its base's scenes
   * (CtBaseMockup). Read from the older mockupScenes text / mockupRefs when a product has no blocks yet
   * (lib/mockup-prompt.ts mockupBlocksOf). Written by the server only (POST products/:id/mockups/blocks, a mockup call).
   */
  mockupBlocks: CtMockupBlock[];
  /**
   * The product base's reference pictures as THIS product uses them (asked 2026-11-24: "bỏ trên sản phẩm đó và thay bằng
   * ảnh tham chiếu khác, chỉ với sản phẩm đó chứ không thay thẳng vào product base"): sent with every block that has no
   * pictures of its own. null = the base's own (CtBaseMockup.refs, follows the base page); [] = none. Written by the
   * server only (POST products/:id/mockups/base-refs).
   */
  mockupBaseRefs: string[] | null;
  /**
   * Each mockup a different custom pick of what the customer can change (asked 2026-11-17: version, options, names, a
   * different sample person in each photo zone — lib/mockup-variants.ts). The Mockups box's tick as last used; on by
   * default. Written by the server when mockups are made, never by a design save.
   */
  mockupVary: boolean;
  /**
   * The product's mockups in the order they go to Shopify (asked 2026-11-19: drag to sort in "Ảnh sản phẩm", the
   * Deploy page shows and keeps the same order). Ids not here (new mockups) come after (lib/deploy-media.ts).
   */
  mockupOrder: string[];
  /** Mockups NOT sent to Shopify (unticked in "Ảnh sản phẩm" / the Deploy page); a deploy writes what it left out. */
  mockupOff: string[];
  /**
   * The Deploy page's "Lưu nháp" (asked 2026-11-20: title + description written ahead, mockups later, then one click on
   * Deploy). Used instead of the Shopify product's text while it is newer than the last deploy (lib/deploy-draft.ts).
   * Written by the deploy page / MCP save_deploy_draft / make_product_from_artwork only, never by a design save.
   */
  deployDraft: CtDeployDraft | null;
  /** A box on the Shopify product page for the customer to type a note (not printed) — set by Lưu nháp / deploy. */
  customerNote: CtCustomerNote;
  /** A photo upload button on the Shopify product page (nothing drawn, the photo's link goes with the order). */
  customerPhoto: CtCustomerPhoto;
  /** Picked for ads (asked 2026-12-03): the list's "Chạy ads" filter — FlexiPrint only, nothing on Shopify. Deployed products only. */
  adsPick: boolean;
}

/** CtProductConfig.deployDraft */
export interface CtDeployDraft {
  title: string;
  descriptionHtml: string;
  tags: string[];
  productType: string;
  vendor: string;
  status: CtShopifyStatus;
  collectionIds: string[];
  primaryCollectionId: string | null;
  savedAt: string;
}

/**
 * CtProductConfig.customerNote (asked 2026-11-20): a text box on the product page; what the customer types goes in the
 * order line as the property named `label` (never printed). required = Add to cart refused while it is empty.
 */
export interface CtCustomerNote {
  enabled: boolean;
  label: string;
  placeholder: string;
  required: boolean;
  maxChars: number;
}

/**
 * CtProductConfig.customerPhoto (asked 2026-11-30, Trang's pet blankets sold as plain products): an upload button on
 * the product page, beside the note box. The photo goes to flexi2 storage as it is — no AI, no preview, nothing drawn —
 * and its link goes in the order line as the property named `label`; a designer makes the print by hand.
 */
export interface CtCustomerPhoto {
  enabled: boolean;
  label: string;
  required: boolean;
  /** Most photos the customer may upload (1..CT_CUSTOMER_PHOTO_MAX, asked 2026-12-02); their links go in the one order property, one per line. */
  maxPhotos: number;
  /** true (asked 2026-12-02) = Add to cart only with EXACTLY maxPhotos photos (a 4-pet blanket wants 4). Set on the artwork by MCP customer_photo.exact_count, carried to its products. */
  exact: boolean;
}

/** Most photos the customer photo button takes. */
export const CT_CUSTOMER_PHOTO_MAX = 10;

/** CtProductConfig.previewBox — the sheet's box (photo px, like CtBaseProductConfig.preview.box) on the photo `url`. */
export interface CtPreviewBox {
  url: string;
  box: { x: number; y: number; w: number; h: number };
}

/** POST products/:id/preview-box — where the artwork canvas should sit on the preview photo (photo px); null = the base's. */
export interface CtPreviewBoxBody {
  box: { x: number; y: number; w: number; h: number } | null;
}

/** CtProductConfig.versionPhoi — one version's AI phôi on one base. */
export interface CtVersionPhoi {
  baseId: string;
  /** The version (main asset id). */
  mainId: string;
  url: string;
  width: number;
  height: number;
  /** Where the artwork canvas sits on the photo (photo px). */
  box: { x: number; y: number; w: number; h: number };
  at: string;
  /** "ai" = drawn by the AI (default), "folder" = the import folder's own preview (2026-11-08: never drawn again). */
  source?: "ai" | "folder";
}

/**
 * A customer's photo on the storefront, worked on the server (server/photo-tasks.ts, 2026-11-09): the AI style → the
 * finished cut-out → on an acrylic base, the AI phôi WITH that photo (a real photo of the piece as it will be made).
 * Runs on with the page closed; the storefront polls it from any page (storefront/tasks.ts).
 */
export interface CtPhotoTask {
  id: string;
  productId: string;
  regionId: string;
  style: string;
  /** style = the AI style is running · phoi = the photo is ready, its phôi is being drawn · done · failed */
  stage: "style" | "phoi" | "done" | "failed";
  /** The finished photo (style + cut-out + trim), public. */
  photoUrl: string | null;
  /** The customer's upload as sent, public (kept for fulfilment). */
  sourceUrl: string | null;
  /** A multi-photo zone (CtPhotoConfig.multi): every upload as sent, in order (sourceUrl = the first). */
  sourceUrls?: string[];
  /** The latest phôi drawn with the photo (lib/photo-task-key phoiTaskKey says which design it shows). */
  phoi: CtPhotoTaskPhoi | null;
  /** The key of the phôi being drawn now, null = none. */
  phoiPending: string | null;
  error: string | null;
  updatedAt: string;
  /** Seconds the photo should take in all, from the start of the task (server/photo-log.ts) — the store's progress bar. */
  expect?: number;
}

/** One attempt on one image API. */
export interface CtPhotoDraw {
  route: string;
  model: string;
  ms: number;
  ok: boolean;
  error?: string;
}

/** ct_photo_log (migration 056): one AI picture asked from a store. */
export interface CtPhotoLogRow {
  id: string;
  created_at: string;
  /** The page's host (caridora.com). */
  site: string | null;
  product_id: string;
  product_name: string | null;
  sku: string | null;
  style_id: string;
  style_name: string | null;
  /** The customer's photos sent; 0 = a typed name only. */
  photos: number;
  /** Drawn before: served at once. */
  cached: boolean;
  /** lost = still running when the server restarted. */
  status: "running" | "done" | "failed" | "lost";
  route: string | null;
  model: string | null;
  draws: CtPhotoDraw[];
  draw_ms: number | null;
  total_ms: number | null;
  photo_url: string | null;
  error: string | null;
}

/** One image API's usual time, upload to finished picture. */
export interface CtPhotoRouteStat {
  route: string;
  model: string;
  pictures: number;
  median_ms: number | null;
  p90_ms: number | null;
  max_ms: number | null;
  failed_tries: number;
}

/** GET photo-log */
export interface CtPhotoLogList {
  rows: CtPhotoLogRow[];
  stats: CtPhotoRouteStat[];
  /** More rows than were read. */
  capped: boolean;
}

export interface CtPhotoTaskPhoi {
  key: string;
  mainId: string;
  url: string;
  width: number;
  height: number;
  /** Where the artwork canvas sits on the photo (photo px). */
  box: { x: number; y: number; w: number; h: number };
}

/** GET products/:id/version-phoi */
export interface CtVersionPhoiStatus {
  phoi: CtVersionPhoi[];
  /** The AI jobs (newest first): description = the version id, status running / done / failed. */
  jobs: CtPackImage[];
}

/**
 * CtProductConfig.placement — how the artwork sits in its base's khuôn. `scale` > 1 = the artwork bigger in the khuôn
 * (the khuôn smaller on the artwork), x / y = the artwork moved by that fraction of the khuôn's width / height.
 */
export interface CtBasePlacement {
  scale: number;
  x: number;
  y: number;
}

/** CtProductConfig.artworkLink */
export interface CtArtworkLink {
  /** The product row that holds the artwork. */
  artworkId: string;
  /** The artwork's revision this snapshot was taken at. */
  revision: number;
  /** Artwork region / item id → this product's copy (kept across updates, so per-option mockups stay keyed). */
  regionMap: Record<string, string>;
  itemMap: Record<string, string>;
  /** The artwork's own pictures (versions, uploads — not mockups) at snapshot time: the product reads only these, so
   * a version the artwork adds later never shows up in it. */
  assetIds: string[];
  syncedAt: string;
}

/** GET products/:id/artwork-products — the products made from this artwork. */
export interface CtArtworkProductRow {
  id: string;
  name: string;
  revision: number;
  published_version: number | null;
  shopify: boolean;
  updated_at: string;
}

/** The artwork a linked product points to, with its current revision (for the "Có bản artwork mới" badge). */
export interface CtArtworkSource {
  id: string;
  name: string;
  revision: number;
}

/** CtProductConfig.printSilhouette: how the silhouette is made from the print sheet. */
export interface CtPrintSilhouette {
  enabled: boolean;
  /** px the shape grows past the printed pixels (the cut margin), 0–60. Not used when the product has a khuôn. */
  offset: number;
  /** A hanging tab with a round hole at the top centre of the shape (ornaments). */
  hole: boolean;
  /** The tab's outer diameter, % of the shape's width (default 9). */
  holeSize: number;
}

/** A reference picture over the print file (CtProductConfig.printGuide): stretched to the print file's box. */
export interface CtPrintGuide {
  url: string;
  width: number;
  height: number;
  name: string;
}

/**
 * A font uploaded to the team's font library (asked 2026-11-04): every text layer of every product can use it.
 * Stored as one list in ct_settings 'fonts' (server/fonts.ts); a text layer using it keeps the file's URL
 * (CtTextConfig.fontUrl) so the canvas, the storefront and the server print draw it without the library.
 */
export interface CtLibraryFont {
  id: string;
  /** The CSS family name the file is registered under (unique in the library). */
  family: string;
  /** Shown in the font list. */
  name: string;
  url: string;
  format: CtLibraryFontFormat;
  user_id: string | null;
  created_at: string;
}

export type CtLibraryFontFormat = "ttf" | "otf" | "woff";

/** GET artworks — every product's finished artworks, for the dashboard's Artwork tab. */
export interface CtArtworkRow {
  artwork: CtAsset;
  /** The product it was built for: its name, and its first mockup (the artwork on the phôi) as the preview. */
  product: { id: string; name: string; thumbnail_url: string | null; mockup_url: string | null } | null;
  /** The version (main asset) it is the artwork of, when it still exists. */
  versionName: string | null;
}

/** POST char/extract — layers of a product saved as a bộ clipart of their own (server/char/extract-set.ts). */
export interface CtExtractSetBody {
  name: string;
  /** The product the layers come from. */
  productId: string;
  /** The canvas they sit on (the version's artboard): the new bộ keeps it, so every layer stays where it was. */
  width: number;
  height: number;
  regions: CtRegion[];
  items: CtRegionItem[];
  /** PNG data URL of the layers drawn together (the bộ's picture in the library). */
  preview: string;
  /** Picked in the library on this bộ (its product = productId): the new bộ is its child. */
  fromSetId?: string;
}

export interface CtExtractSetResult {
  project: CtCharProject;
  productId: string;
  layers: number;
  /** Layers left out (they use the product's own pictures, not library clipart). */
  skipped: number;
}

/**
 * A product photo whose named zones are repainted with what the customer picks (trousers on a table): each zone of
 * the khuôn in has its outline on the photo; a fill layer's pattern is drawn into it and the photo's own light and
 * folds are multiplied back over it (lib/zone-mockup.ts). No flat print file is bent onto the photo.
 */
export interface CtZoneMockup {
  id: string;
  name: string;
  url: string;
  width: number;
  height: number;
  /** khuôn zone id → its outline on the photo (photo px). */
  zones: Record<string, CtShape>;
  /** Pattern tile width on the photo, px (how big the print looks on it). */
  tile: number;
  /** How strongly the photo's shading shows through (0–1). */
  shading: number;
}

/**
 * A tổ hợp used as the customer's editing canvas: its scene (background, hands, props…) with every product frame
 * showing the LIVE design instead of the rendered product — the competitor's "ornament on the tree" preview.
 * Frame k shows design k of a pack (wrapping); with one design every frame shows it.
 */
export interface CtMockupEdit {
  /** The tổ hợp (mockup asset) it was made from. */
  assetId: string;
  /** Its scene; frames keep their box / shadow / cord, their own picture is dropped. */
  slide: CtPackSlide;
  /** Product frame id → its material's hanger (hole + cord). */
  frames: Record<string, { hole: boolean; cord: CtCordStyle }>;
  /**
   * The vật liệu version the tổ hợp's frames picked ("có dây"; "" = base): the storefront draws the design in it,
   * whatever option the customer picks. null = the product's own (config.material.version).
   */
  materialVersion: string | null;
}

/** What a published template carries (no design samples). */
export type CtPublicProductConfig = Omit<CtProductConfig, "samples" | "printGuide" | "artworkRevision" | "artworkLink" | "placement" | "baseFrameId" | "previewBox" | "mockupBlocks" | "mockupBaseRefs" | "mockupVary" | "mockupOrder" | "mockupOff" | "deployDraft" | "customerNote" | "customerPhoto" | "adsPick">;

/**
 * What a ct_products row is (migration 031, asked 2026-11-07 — Teeinblue's Artwork / Campaign):
 *   artwork  a design: layers, options, every version, khuôn, phôi, preview, print file. Sets, imports and hand-made
 *            designs are artworks. Never sold as such.
 *   product  what is sold: a base product (variants + price) + a snapshot of a finished artwork (config.artworkLink),
 *            with its own title, mockups and Shopify link.
 */
export type CtProductKind = "artwork" | "product";

export interface CtProduct {
  id: string;
  user_id: string;
  name: string;
  /** Migration 031; absent on rows read before it ran = "artwork". */
  kind?: CtProductKind;
  /** A "product" row: the base product it is made on (variants, price, product type). */
  base_product_id?: string | null;
  /** A "product" row: its SKU, n0x-POD-yyy in the standard form (migration 040, lib/sku.ts); null = none yet. */
  sku?: string | null;
  /** The Shopify store the artwork / product belongs to (migration 032, CtStore.id); absent before it ran. */
  store_id?: string;
  status: CtProductStatus;
  main_asset_id: string | null;
  thumbnail_url: string | null;
  notes: string;
  /** Added by migration 002; absent on rows read before it ran. Stored partial; lib/design normalizeProductConfig fills it. */
  config?: Partial<CtProductConfig>;
  /** Latest published template version (migration 002); null = never published. */
  published_version?: number | null;
  published_at?: string | null;
  /** Its Shopify product, once deployed (migration 018). */
  shopify?: CtShopifyLink | null;
  created_at: string;
  updated_at: string;
}

/** The list's "Người đăng" filter (migration 038): one person who posted in this store's list, counted in the DB. */
export interface CtListPerson {
  id: string;
  name: string;
  n: number;
}

export interface CtProductListRow extends CtProduct {
  /** A "product" row: its base product's name. */
  base_product?: { id: string; name: string } | null;
  main_asset: Pick<CtAsset, "url" | "width" | "height"> | null;
  /** The product's first mockup (the card shows it before the main object). */
  mockup_url: string | null;
  /** Who made it (user_profiles nickname, else email; asked 2026-11-20 "hiển thị người đăng"). */
  owner_name?: string | null;
  /** An artwork: its first saved print file (Lưu artwork) — the card's picture. */
  preview_url?: string | null;
  /** Made from an artwork (config.artworkLink): its name and whether the artwork has a newer revision. */
  artwork_from?: { id: string; name: string; outdated: boolean } | null;
  /** Products made from this artwork. */
  artwork_users?: number;
  /** Hearts (migration 044, asked 2026-12-04): how many users hearted it, and whether the caller did. */
  hearts?: number;
  hearted?: boolean;
}

export interface CtGeneration {
  id: string;
  user_id: string;
  /** NULL for library generations (ComfyUI studio). */
  product_id: string | null;
  target_role: CtAssetRole;
  parent_asset_id: string | null;
  provider: CtGenerationProvider;
  model: string;
  prompt: string;
  reference_asset_ids: string[];
  params: CtGenerationParams;
  status: CtGenerationStatus;
  error: string | null;
  created_at: string;
  finished_at: string | null;
}

export interface CtGenerationParams {
  aspectRatio: CtAspectRatio;
  count: number;
  transparent: boolean;
}

/** Everything the editor needs in one fetch. */
export interface CtProductBundle {
  product: CtProduct;
  assets: CtAsset[];
  regions: CtRegion[];
  items: CtRegionItem[];
  generations: CtGeneration[];
}

// ---------------------------------------------------------------------------
// Product scene + tổ hợp (mockups) — lib/mockup.ts, migration 007
// ---------------------------------------------------------------------------

/**
 * The product shown on a background (Thiết kế → Nền): the design (main + its
 * layers, in main px) is drawn into `box`, in background px. Print files
 * never use it.
 */
export interface CtProductScene {
  /** null = no background (the design alone). */
  url: string | null;
  width: number;
  height: number;
  box: { x: number; y: number; w: number; h: number };
  /**
   * A clear plate drawn under the design (2026-11-08: a cut-to-shape acrylic's phôi made from the design itself, for
   * every version — Teeinblue draws one photo per version by hand). `border` = the plate's margin around the printed
   * pixels, a fraction of the box's width. Absent = the photo is the phôi (or a plain background).
   */
  plate?: { border: number };
  /**
   * A picture laid OVER the design, same px as `url` (2026-11-11, Printbelle's mockup "main" layer): opaque where the
   * product isn't (hides the design reaching past the blanket's edge, the hood…), see-through with the folds' shade
   * where it is. With it the design is pasted flat — the overlay is the light.
   */
  overlay?: string;
}

/**
 * A tổ hợp: one mockup picture made by hand in the editor — a stack of
 * frames: background fills (colour / gradient), image frames (photos, hands),
 * product frames (a main version drawn with the product's design content and
 * its material) and text. Saved on the product as a mockup (meta.scene);
 * several make a set (CtMockupPack, a template) that other products of the
 * kind reuse — their own versions + design content go in the frames.
 */

/** Layer box in canvas px; rotation (degrees, clockwise) about its centre. */
export interface CtPackBox {
  x: number;
  y: number;
  w: number;
  h: number;
  rotation: number;
}

export type CtPackBlend = "normal" | "multiply" | "screen" | "overlay" | "soft-light" | "darken" | "lighten";

/** Part of a layer's content that shows, as fractions of the uncropped content (0..1). */
export interface CtPackCrop {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * A lasso cut on a layer: the outline as (u, v) pairs, fractions of the layer's full (uncropped, unflipped) content,
 * so it stays on the content when the layer moves, turns, flips or is cropped. `keep` = only the inside stays;
 * otherwise the inside is cut away.
 */
export interface CtPackCut {
  points: number[];
  keep: boolean;
}

interface CtPackLayerBase {
  id: string;
  name: string;
  /** What shows on the scene — the cropped part when `crop` is set. */
  box: CtPackBox;
  opacity: number;
  hidden: boolean;
  /** Cắt (image and product frames): the content is box / crop big, only `crop` of it shows; absent = all. */
  crop?: CtPackCrop | null;
  /** Mirrored along the layer's own axes. */
  flipX?: boolean;
  flipY?: boolean;
  /** Cắt (lasso), in order. */
  cuts?: CtPackCut[];
}

/** Image frame: a photo (background, fingers holding the ornament, stickers). */
export interface CtPackImageLayer extends CtPackLayerBase {
  type: "image";
  url: string;
  /** "original" = the frame is the photo's real pixel size (drawn like cover); "stretch" only for the product scene. */
  fit: "cover" | "contain" | "original" | "stretch";
  blend: CtPackBlend;
  /** Gaussian blur of the photo (CSS blur), scene px; 0 = sharp. */
  blur: number;
}

/** Linear gradient across a fill frame (lib/gradients.ts presets). */
export interface CtPackGradient {
  /** Preset name, "" = custom. */
  name: string;
  /** CSS colours, evenly spaced, first = start. */
  colors: string[];
  /** CSS angle: 0 = bottom → top, 90 = left → right. */
  angle: number;
}

/** Background frame: a flat colour, or a gradient when `gradient` is set. */
export interface CtPackFillLayer extends CtPackLayerBase {
  type: "fill";
  color: string;
  gradient: CtPackGradient | null;
}

export interface CtPackShadow {
  enabled: boolean;
  /** px on the canvas */
  blur: number;
  dx: number;
  dy: number;
  /** 0..1 */
  opacity: number;
}

/**
 * A product in the scene: a main version with the product's design content
 * (CtProductConfig.samples), drawn with its material, contain-fitted
 * (trimmed) into the box.
 */
export interface CtPackFrameLayer extends CtPackLayerBase {
  type: "frame";
  /** Which main version, by position (0 = default) — another product of the set puts its own version there. */
  mainIndex: number;
  /** Saved artwork (composite) whose AI material version is drawn instead of the assembled one; null = assembled. */
  artworkId: string | null;
  /**
   * The version's material picture this frame shows (a vật liệu version, its đa sắc, or the vật liệu of a đa sắc
   * of the version); null = the version's default material. Product-specific: a template drops it.
   */
  pictureId: string | null;
  shadow: CtPackShadow;
  /** Hole + cord: "auto" = as the material's rules say. */
  hanger: "auto" | "on" | "off";
  /** Cord length, canvas px (from the hole, upwards). */
  cordLength: number;
  /** Cord tilt, degrees (0 = straight up). */
  cordAngle: number;
}

export interface CtPackTextLayer extends CtPackLayerBase {
  type: "text";
  text: string;
  fontFamily: string;
  fontWeight: number;
  fontSize: number;
  color: string;
  align: "left" | "center" | "right";
  /** Text shadow for legibility on photos. */
  shadow: boolean;
}

/** One brush stroke, scene px: the path (x0, y0, x1, y1…) and the brush diameter; `erase` takes the blur off again. */
export interface CtPackBrushStroke {
  points: number[];
  size: number;
  erase: boolean;
}

/**
 * Cọ làm mờ: wherever it is painted, everything under it (all layers below, merged) shows blurred. Covers the
 * whole scene; its box is not used.
 */
export interface CtPackBlurLayer extends CtPackLayerBase {
  type: "blur";
  /** Blur radius, scene px. */
  strength: number;
  strokes: CtPackBrushStroke[];
}

export type CtPackLayer = CtPackFillLayer | CtPackImageLayer | CtPackFrameLayer | CtPackTextLayer | CtPackBlurLayer;
export type CtPackLayerType = CtPackLayer["type"];

/** One tổ hợp (scene). */
export interface CtPackSlide {
  id: string;
  name: string;
  width: number;
  height: number;
  /** LEGACY fill under every layer — normalizeSlide turns it into a fill frame; always "" now. */
  background: string;
  /** Bottom first. */
  layers: CtPackLayer[];
}

/** A named set of tổ hợp (library, ct_mockup_packs). */
export interface CtMockupPack {
  id: string;
  user_id: string | null;
  name: string;
  notes: string;
  slides: CtPackSlide[];
  thumbnail_url: string | null;
  sort_order: number;
  created_at: string;
  updated_at: string;
  can_edit?: boolean;
}

export interface CtMockupPackBody {
  name: string;
  notes: string;
  slides: CtPackSlide[];
  thumbnail_url: string | null;
}

// ---------------------------------------------------------------------------
// Clipart library (migration 006)
// ---------------------------------------------------------------------------

/** What the origins of a category are used as. */
export type CtCategoryUsage = "main" | "element";

/**
 * How a category grows:
 *   origin_set   independent originals of one kind (each car model, each hobby icon)
 *   variant_set  one silhouette in many colours / styles (dumpling × 10 colours)
 */
export type CtCategoryMode = "origin_set" | "variant_set";

export type CtCategoryAnchor = "center" | "bottom";

/**
 * auto: keep the model's alpha when it returned a transparent background, else cut it out (BiRefNet).
 * The others are legacy values of categories saved before the rule left the dialog — read as "auto".
 */
export type CtCategoryBackground = "auto" | "transparent" | "cutout" | "none";

/** Generation / normalisation rules every clipart of a category follows (ComfyUI nodes enforce them). */
export interface CtCategoryRules {
  /** Output canvas, px — every clipart of the set shares it so they swap in place. */
  canvas: { w: number; h: number };
  /** Subject size as a fraction of the canvas' shorter side. */
  fill: number;
  anchor: CtCategoryAnchor;
  background: CtCategoryBackground;
  /** Set members keep the origin's exact alpha (same outline, same size). */
  lockSilhouette: boolean;
  /**
   * The finished product's outline:
   *   alpha  cut along the clipart's own outline (acrylic die-cut, sticker) — the clipart is the object alone, its
   *          vật liệu follows its alpha
   *   frame  a fixed shape (round ceramic ornament, trousers, a framed print) — the clipart is a full-bleed picture,
   *          background included; a product's khuôn vật liệu cuts the shape (lib/material-frame)
   */
  shape: CtProductShape;
  /** Style pack (ct_presets kind style_pack) — required for a new category. */
  stylePackId: string | null;
  /**
   * Material versions every new origin gets (ct_presets kind material). The flat clipart is always made;
   * each id here adds one rendition of it (FP Material, identical to the flat one + the material).
   */
  materialIds: string[];
  /**
   * Reference photos of the set's look (public urls, saved from "Tạo prompt bằng AI"): the image model gets them
   * with every new origin of the category — not only the LLM that wrote the spec / style pack.
   */
  refs: string[];
  /**
   * Chi tiết thành phẩm: what the finished product of THIS category has besides its material (a hanging hole,
   * a spring and a cord, a visor clip…). Never part of the flat clipart (the file the factory gets): only the
   * material versions get them (FP Material). Copied — never shared — between categories.
   */
  details: CtMaterialSpec[];
  /** Photos of the finished product (public urls): the material step's image model gets them, never the flat drawing. */
  productRefs: string[];
  /** The editor's description the details were read from. */
  detailsNote: string;
  /**
   * The product this category is the folder of (server/artworks.ts): its artworks and — a v2 bộ nhân vật — its
   * layer cliparts live here; renaming the product renames the category. null = an ordinary category.
   */
  productId: string | null;
}

export type CtProductShape = "alpha" | "frame";

export interface CtClipartCategory {
  id: string;
  user_id: string | null;
  parent_id: string | null;
  name: string;
  usage: CtCategoryUsage;
  mode: CtCategoryMode;
  spec: string;
  rules: CtCategoryRules;
  sort_order: number;
  created_at: string;
  updated_at: string;
  /** Origins in the category (list endpoint only). */
  count?: number;
  can_edit?: boolean;
}

export interface CtCategoryBody {
  name: string;
  parent_id: string | null;
  usage: CtCategoryUsage;
  mode: CtCategoryMode;
  spec: string;
  rules: CtCategoryRules;
  sort_order?: number;
}

export interface CtUpdateClipartBody {
  name?: string;
  spec?: string;
  tags?: string[];
  category_id?: string | null;
  sort_order?: number;
  license?: string;
  meta?: CtAssetMeta;
}

export type CtPresetKind = "style_pack" | "material" | "scene";

/**
 * Material rules — the physical facts of a material version, on top of its
 * prompt. The look rules go into the AI prompt (services/comfy FP Material);
 * the hanger (hole + cord) is drawn by the mockup renderer (lib/mockup.ts),
 * since a cord reaches outside the plate the AI's outline is locked to.
 */
export interface CtMaterialRules {
  /** Same as the flat clipart, pixel for pixel — only the material is added. */
  keepExact: boolean;
  /** Realistic detail: thickness, polished edge, glossy highlights. */
  realistic: boolean;
  /** Round hanging hole near the top. */
  hole: boolean;
  /** Cord through the hole. */
  cord: CtCordStyle;
}

export type CtCordStyle = "none" | "gold" | "silver" | "red" | "white";

export interface CtPresetParams {
  /** Material (older presets): re-apply the source alpha so the rendition keeps the exact outline. */
  lockSilhouette?: boolean;
  /** Material (older presets): rules of the physical product (absent = all off). */
  rules?: CtMaterialRules;
  /** Preferred model id for this preset. */
  model?: string;
  /**
   * Material: what becomes of the printed artwork. "print" — it stays the original pixels, the material is
   * built around it (clear acrylic, wood cut-out); "surface" — the material covers it (glitter, embroidery).
   * Absent = an older preset (the material version is drawn inside the clipart's outline).
   */
  art?: CtMaterialArt;
  /**
   * Material, older presets only: details (hole, cord…). They belong to the category now (CtCategoryRules.details,
   * migration 009 moves them); the studio no longer reads them.
   */
  specs?: CtMaterialSpec[];
  /** Reference photos of the finished product (public urls): the image model gets them with the artwork. */
  refs?: string[];
  /** Style pack / material: the editor's description the prompt (and the material's details) were written from. */
  note?: string;
}

export type CtMaterialArt = "print" | "surface";

/**
 * A detail a material adds — free text, read from the editor's description and reference photos (never a fixed
 * option list: a hanging hole, a cord, a flower, a cup handle…). Where it goes is part of the text.
 */
export interface CtMaterialSpec {
  /** For the image model, English. */
  text: string;
  /**
   * "always": part of every material version. "version": one more version WITH it — an edit of the base,
   * so everything else (hole, plate, art) sits exactly where it is in the base.
   */
  mode: CtMaterialSpecMode;
  /** The version's name ("có dây") — mode "version". */
  label: string;
}

export type CtMaterialSpecMode = "always" | "version";

export interface CtPreset {
  id: string;
  user_id: string | null;
  kind: CtPresetKind;
  name: string;
  prompt: string;
  reference_asset_ids: string[];
  params: CtPresetParams;
  sort_order: number;
  created_at: string;
  updated_at: string;
  can_edit?: boolean;
}

/** GET library/cliparts */
export interface CtLibraryQuery {
  category?: string | null;
  q?: string;
  /** Only origins (parent_id NULL); their set members / renditions come along. */
  withChildren?: boolean;
}

/** Where a library clipart is used — deleting it is refused while this is non-empty. */
export interface CtClipartUsage {
  productId: string;
  productName: string;
}

// ---------------------------------------------------------------------------
// Customer-side selection (what a storefront order would carry)
// ---------------------------------------------------------------------------

/** Chosen main version, stored under CT_MAIN_KEY in a CtSelection. */
export interface CtMainSelection {
  kind: "main";
  assetId: string | null;
  /** A sub-option of that version (CtMainOptionConfig.subOptions); absent / null = the version's own picture. */
  optionId?: string | null;
}

export interface CtImageSelection {
  kind: "image";
  /** Chosen variant (or the sub asset itself when it has no variants); null = none. */
  assetId: string | null;
}

export interface CtTextSelection {
  kind: "text";
  text: string;
  /** Chosen sub-option (CtRegionConfig.options); absent / null = the zone's own look. */
  optionId?: string | null;
}

export interface CtPhotoSelection {
  kind: "photo";
  /** Object URL / public URL of the RENDERED photo (after style + cut-out) — what the compositor draws. */
  url: string | null;
  transform: CtTransform;
  /** Style the customer picked; absent = "original" (selections saved before styles existed). */
  style?: CtPhotoStyleRef;
  /** The customer's untouched upload, kept for fulfilment when url is a processed version. */
  sourceUrl?: string | null;
  /** A multi-photo zone (CtPhotoConfig.multi): every untouched upload, in order (sourceUrl = the first). */
  sourceUrls?: string[];
  /** Chosen sub-option (CtRegionConfig.options); absent / null = the zone's own shape. */
  optionId?: string | null;
}

export type CtRegionSelection = CtImageSelection | CtTextSelection | CtPhotoSelection;

/** regionId -> selection, plus the main version under CT_MAIN_KEY. */
export type CtSelection = Record<string, CtRegionSelection | CtMainSelection>;

/** Selection key of the main version (region ids are UUIDs, so it cannot collide). */
export const CT_MAIN_KEY = "$main";

// ---------------------------------------------------------------------------
// Published template — what the Shopify storefront renders
// ---------------------------------------------------------------------------

/** The asset fields rendering needs; CtAsset satisfies it. */
export type CtRenderAsset = Pick<
  CtAsset,
  "id" | "role" | "parent_id" | "name" | "url" | "width" | "height" | "meta" | "sort_order" | "created_at"
>;

/**
 * Immutable snapshot written by "Publish" (ct_templates). The storefront loads
 * the latest one and renders it with lib/compositor.ts — the same code as the
 * editor, so the cart preview matches what was designed.
 */
export interface CtTemplate {
  schema: 1;
  productId: string;
  version: number;
  name: string;
  publishedAt: string;
  /** Default main; all zone geometry is in its pixel space. */
  mainAssetId: string;
  width: number;
  height: number;
  config: CtPublicProductConfig;
  assets: CtRenderAsset[];
  regions: CtRegion[];
  items: CtRegionItem[];
  /** Names of the AI styles the zones offer (no prompt / model). */
  aiStyles?: CtPublicAiStyle[];
  /**
   * Each custom layer's default picture (layer id → asset id), as picked in the editor. A layer with 2+ pictures is
   * a pick-only option for the customer (a set of hairstyles); with one it is simply drawn.
   */
  picks?: Record<string, string | null>;
}

export interface CtPublishResponse {
  version: number;
  publishedAt: string;
  /** Public JSON endpoint the storefront section fetches. */
  templateUrl: string;
}

export interface CtPublicUploadResponse {
  url: string;
  /** A preview of a product whose print file the server draws (server/cart-print.ts): where that file will be. */
  printUrl?: string;
}

// ---------------------------------------------------------------------------
// API payloads
// ---------------------------------------------------------------------------

export type CtAspectRatio = "1:1" | "3:4" | "4:3" | "9:16" | "16:9";

export interface CtCreateProductBody {
  name: string;
}

/**
 * POST products/artwork — a hand-made artwork (asked 2026-11-07): on a base product's khuôn in (its sheet, cut line,
 * phôi) or on a blank canvas of any size; layers are added in the editor.
 */
export interface CtCreateArtworkBody {
  name: string;
  baseProductId?: string | null;
  /** Without a base product (or one with no khuôn): the canvas, px. */
  width?: number;
  height?: number;
}

/** POST products/:id/artwork-products — a product (what is sold) made from this artwork on a base product. */
export interface CtCreateFromArtworkBody {
  name?: string;
  baseProductId: string;
}

/** POST products/:id/clone — a copy of a product (its design as it is), on the same base or `baseProductId`. */
export interface CtCloneProductBody {
  name?: string;
  baseProductId?: string;
}

/** POST base-products/:id/clone */
export interface CtCloneBaseBody {
  name?: string;
}

// ---------------------------------------------------------------------------
// Product base (ct_base_products, migration 031) — server/base-products.ts
// ---------------------------------------------------------------------------

/** A print area of a base product (Teeinblue "printarea"): the file the factory takes for that side. */
export interface CtPrintArea {
  id: string;
  name: string;
  width: number;
  height: number;
  dpi: number;
}

export interface CtBaseProductFulfillment {
  provider: string;
  catalogId: string;
}

/**
 * Fulfillers a product base can be imported from (asked 2026-11-11, like Teeinblue's "Import products from
 * API-integrated Fulfillment"): Printbelle through its public catalog API, Merchize through Teeinblue (Merchize has
 * no public catalog API; flexi2 imports it on the Teeinblue portal, reads it, then archives that Teeinblue copy),
 * Printway (2026-11-29) through the open API its website reads (server/printway.ts).
 */
export type CtFulfillProvider = "printbelle" | "merchize" | "printway";

/**
 * One row of choices the customer picks on Shopify (2026-11-24: the base owns its variants): "Material" →
 * Plush Blanket, Sherpa Blanket; "Size" → 30 x 40 inches, … Every combination is one variant; the price table only
 * prices them.
 */
export interface CtBaseOption {
  id: string;
  name: string;
  values: string[];
}

/** One variant of the fulfiller's product: what the factory sells it as and what it costs us. */
export interface CtBaseVariant {
  id: string;
  size: string;
  color: string;
  colorHex: string | null;
  /** The fulfiller's code put on an order ("URGOP/7CM", "LFBKUS000000AA10"). */
  sku: string;
  /** Base cost, USD (the fulfiller's price to us). null = it does not say. */
  cost: number | null;
  weightG: number | null;
  /** The print area this variant prints on (a CtPrintArea name, or the fulfiller's own name for it). */
  printArea: string;
  /** That print area's size, px — Merchize gives some variants their own (a 2-side ornament prints taller). */
  printWidth: number | null;
  printHeight: number | null;
}

/** Where an imported base came from (config.source); null on bases made by hand. */
export interface CtBaseSource {
  provider: CtFulfillProvider;
  catalogId: string;
  /** "printbelle" / "printway" = that fulfiller's own API · "teeinblue" = read off a Teeinblue product base (teeinblueId). */
  via: "printbelle" | "teeinblue" | "printway";
  teeinblueId: number | null;
  importedAt: string;
  /** The fulfiller's product photos, copied to our storage. */
  photos: string[];
  /**
   * The fulfiller's own khuôn / mockup files to open by hand (2026-11-11: Merchize's PSD templates + mockups on Google
   * Drive, linked from merchize.com — too varied to read automatically). Printbelle: its Template.tif folder.
   */
  links?: CtBaseSourceLink[];
  /**
   * Why no khuôn in was made from the fulfiller's file (2026-11-16): set by import / "Khuôn + phôi …" when the file is
   * missing or drawn in a way the reader doesn't know, cleared when a khuôn is made. The base page shows it so the
   * editor tells the dev (or makes the khuôn by hand).
   */
  khuonIssue?: string;
  /**
   * The fulfiller's own phôi as imported (blank + overlay + box, 2026-11-18) — kept when the preview moves to an AI
   * background, so the khuôn's phôi trơn and later backgrounds still copy its material and texture.
   */
  phoi?: CtProductScene | null;
}

export interface CtBaseSourceLink {
  label: string;
  url: string;
}

/**
 * How a base product's piece is cut, and what its print file looks like (2026-11-08: the base owns it, artworks only
 * hold the design):
 *   khuon  a fixed shape (round ceramic / glass): the khuôn in (templateId) is laid on the artwork, the print is cut to it
 *   alpha  cut along the design's own outline + `borderMm` (acrylic): the silhouette is made per version
 *   none   printed flat as designed (plush doll, clothes)
 */
export type CtBaseCutMode = "khuon" | "alpha" | "none";

export interface CtBaseCut {
  mode: CtBaseCutMode;
  /** alpha: margin of plate around the printed pixels, mm. */
  borderMm: number;
  /** The print file carries the solid-black silhouette above the print (one file twice as tall — Merchize acrylic).
   * Always true since 2026-11-10 (every print file has it); kept for old rows. */
  silhouette: boolean;
  /** alpha: a hanging tab with a hole at the top (ornaments). */
  hole: boolean;
  /** The tab's diameter, % of the shape's width. */
  holeSize: number;
}

export interface CtBaseProductConfig {
  /** Shown on the product page until the product's own description replaces it. */
  description: string;
  /** Shopify product type — the store's shipping collections key on it ("Acrylic Ornament"). */
  productType: string;
  /** The piece's material (pricing, mockup prompts, priceTableFor). */
  material: CtMaterialId;
  /** The Shopify options of the products on this base (≤ 3 with the pack): every combination is a variant. */
  options: CtBaseOption[];
  /** The Notion price table that prices those variants (+ the packs). */
  priceTableId: string | null;
  /** The khuôn in of the piece (ct_print_templates): artworks for it start from its sheet, cut line and phôi. */
  templateId: string | null;
  /**
   * Confirmed on the base page (2026-11-16): this kind of product needs no khuôn (Poseable Doll — artwork = print area
   * canvas). Hides the "chưa có khuôn" warning; false again once a khuôn is picked.
   */
  noKhuon: boolean;
  printAreas: CtPrintArea[];
  fulfillment: CtBaseProductFulfillment;
  notes: string;
  /** How the piece is cut + the print file layout. */
  cut: CtBaseCut;
  /** The fulfiller's variants + base cost (imported bases). The selling prices stay in the Notion price table. */
  variants: CtBaseVariant[];
  /** Imported from a fulfiller: which product, how. null = made by hand. */
  source: CtBaseSource | null;
  /**
   * The preview's photo: a phôi trơn with `box` = where the print sheet sits on it (khuon / none), or, alpha, the
   * background the clear plate made from the design is drawn on (`box` = where the design canvas goes). url null =
   * the khuôn's first phôi (khuon), else no photo.
   */
  preview: CtProductScene;
  /**
   * Backgrounds the AI made for the preview (2026-11-12, asked: "nền đặt phôi lên tự sinh ra cho phù hợp thay vì nền
   * xám" — 3 templates, the AI reads the base's own info to know where the product lives): picking one copies its
   * scene into `preview`. Newest last.
   */
  previewScenes: CtBaseScene[];
  /**
   * When the 3 ready backgrounds were made on their own (import, first open of the base, the cron) — once per base;
   * null = not yet. The editor makes more by hand.
   */
  scenesAuto: string | null;
  /**
   * The print sheet is sewn pieces, not the preview laid flat (2026-11-12, Wearable Hooded Blanket: the preview shows
   * the top of the design on the hood, so the file must carry it on the hood pieces): which part of the design each
   * piece prints. null = the sheet is printed as the design lies on it.
   */
  assembly: CtBaseAssembly | null;
  /** The AI mockup prompts of every product made on it (lib/mockup-prompt.ts). */
  mockup: CtBaseMockup;
  /**
   * The base's own picture (asked 2026-11-23: "ảnh product base là cố định, người dùng phải up lên khi tạo"): the
   * card in the Product base tab and the base picker show it, never a product's newest mockup. Uploaded when the base
   * is made (an import takes the fulfiller's first photo), changed on the base page. null = an old base without one.
   */
  image: string | null;
}

/**
 * The mockup prompts kept on a product base (asked 2026-11-17: "prompt tạo mockup đưa ra khỏi code", one set per base,
 * editable on the base page and over MCP by the base's maker or an admin). A product's own (CtProductConfig.mockupScenes,
 * mockupRefs) wins over these; "" / [] = the next one down (product → base); nothing at all → making mockups is refused (asked 2026-11-18: no hidden prompt).
 */
/** One mockup prompt of a product (CtProductConfig.mockupBlocks): one AI photo. */
export interface CtMockupBlock {
  /** The scene prompt — put into the base's wrap at {scene}, or sent alone when the base has no wrap. */
  prompt: string;
  /** Pictures sent with this prompt only, after the product's front picture (picture 2, 3…); [] = the base's refs. */
  refs: string[];
}

export interface CtBaseMockup {
  /** The scene prompts, one AI photo each — written like the editor's Mockups box (split by ---, empty line, or line). */
  scenes: string;
  /** The whole prompt per scene ({product}, {scene} required), sent as it is; "" = none → mockups refused. */
  wrap: string;
  /** Reference pictures for the setting / style / light (https urls), sent after the product's own front picture. */
  refs: string[];
  /** Pictures (a size chart…) added after the mockups on every deploy of a product on this base (asked 2026-11-18). */
  sizeCharts: string[];
}

/**
 * One sewn piece (CtBaseAssembly): the part of the design `from` — the design as the preview shows it — is printed
 * into `to` on the print sheet, one scale (to.w / from.w), clipped to `shape`. Both in the khuôn sheet's px (on a
 * product: its canvas px).
 */
export interface CtSewnPiece {
  /** "Thân", "Nón (nửa trái)", "Nón (nửa phải)" */
  name: string;
  /** The blanket's body, a hood piece, or any other piece of the sheet (a pocket — not on the preview photo). */
  role: "body" | "hood" | "other";
  /** A hood piece: which half of the hood (seen from behind, as the preview) it carries. */
  half?: "left" | "right";
  /** The piece's outline on the print sheet (its cut line, a little past it). */
  shape: CtShape;
  /** The part of the design it shows (on the preview). */
  from: CtBounds;
  /** Where it lies on the print sheet (same shape as `from`). */
  to: CtBounds;
  /**
   * Where the piece really shows on the phôi photo (asked 2026-11-20: "vùng cắt của cái nón chỉ nên dừng lại ở nẹp
   * chăn"): its own see-through part of the overlay, closed by the seams / trims the overlay keeps opaque — same px as
   * `from`. The preview draws the piece only there; past `from` it shows `from`'s edge mirrored. None = its `from` box.
   */
  clip?: CtShape;
}

/** CtBaseProductConfig.assembly — read off the khuôn (its pieces) + the phôi's overlay (where the hood is). */
/**
 * What a layer reaching above the sheet's top cut line prints (asked 2026-11-13, lib/assembly overflowFolds):
 *  - "wrap"  the general rule for any sheet of sewn pieces: it shows again from the sheet's bottom cut line up, at the
 *            same x — on whatever piece lies there (hood, pocket…) or none; the editor never pushes it anywhere;
 *  - "hood"  the hooded blanket's own rule (2026-11-12): the part above the body's MIDDLE is moved onto the 2 hood
 *            pieces, each its half of the hood (as sewn) — pockets get nothing.
 */
export type CtSheetOverflow = "wrap" | "hood";

/**
 * Which sheet logic read the pieces (server/base-assembly.ts) — one per kind of khuôn, more added when a new khuôn
 * cannot use these: "hooded-blanket" = body + 2 hood pieces (+ pockets), the preview sewn (body → blanket, hood
 * pieces → hood); "sheet" = pieces only, the preview is the sheet on the phôi as before.
 */
export type CtSheetKind = "hooded-blanket" | "sheet";

export interface CtBaseAssembly {
  kind: CtSheetKind;
  overflow: CtSheetOverflow;
  pieces: CtSewnPiece[];
  /** Not used since 2026-11-12 (the khuôn is never moved or redrawn): null. */
  guideUrl: string | null;
  /**
   * Hood halves the other way: by default the hood's left half (seen from behind) is on the piece with its rounded
   * corner on the right (that corner = the seam over the crown, at the middle of the back) — swap puts it on the other.
   */
  swap: boolean;
  /** What was read (for the base page). */
  note: string;
  at: string;
}

/** CtProductConfig.assembly — the base's assembly laid on the artwork canvas (lib/base-fit withBase): the preview is
 * sewn from the sheet (each piece drawn where it shows on the product); the print file is the sheet as it is. */
export interface CtPrintAssembly {
  kind: CtSheetKind;
  overflow: CtSheetOverflow;
  pieces: CtSewnPiece[];
  /** Not used since 2026-11-12. */
  sheetGuide: ({ url: string } & CtBounds) | null;
}

/** The automatic run of a base (server/base-scenes.ts): phôi if it has none, then the 3 templates. */
export interface CtBaseScenesAuto {
  status: "idle" | "running" | "done" | "skipped" | "failed";
  /** What it is doing / why it stopped, for the editor. */
  step: string;
  made: number;
}

/** The 3 ready templates of a preview background (server/base-scenes.ts), or the editor's own words. */
export type CtBaseScenePreset = "home" | "holiday" | "minimal" | "custom";

/** One AI background of a base's preview: the blank piece put in a real place. */
export interface CtBaseScene {
  id: string;
  preset: CtBaseScenePreset;
  /** The editor's own description (custom), else "". */
  prompt: string;
  /** The picture with the print sheet's box on it — what `preview` becomes when picked. */
  scene: CtProductScene;
  /** The preview it was made from (the plain phôi; url null = the khuôn's first phôi) — "Phôi trơn" goes back to it. */
  plain: CtProductScene;
  /** The piece was found on the picture (else its box is where it was on the plain phôi — check it). */
  found: boolean;
  at: string;
  /** Share of the print sheet the overlay hides on each side (overlay scenes; null = not measured). */
  loss?: CtSideLoss | null;
}

/** Share (0–1) of the print sheet hidden on each side of a preview photo, measured through its middle. */
export interface CtSideLoss {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/** GET base-products/:id/republish — the base's products already on the store and which still show an old preview. */
export interface CtBaseStoreState {
  deployed: number;
  stale: Array<{ id: string; name: string }>;
}

/** POST base-products/:id/republish → the templates published again (the store reads them within a few minutes). */
export interface CtBaseRepublishResult {
  published: number;
  failed: string[];
}

/** POST base-products/:id/scenes */
export interface CtBaseSceneRequest {
  preset: CtBaseScenePreset;
  prompt: string;
  /** The plain phôi to put in the scene, as shown (its url resolved: the khuôn's first phôi when the base has none). */
  source: CtProductScene;
  /** What `preview` was before (kept as the scene's `plain`). */
  plain: CtProductScene;
}

export interface CtBaseProduct {
  id: string;
  user_id: string | null;
  name: string;
  config: CtBaseProductConfig;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export interface CtBaseProductBody {
  name: string;
  config: CtBaseProductConfig;
}

/** The khuôn in of a base product as its card / page shows it. */
export interface CtBaseProductTemplate {
  id: string;
  name: string;
  kind: string;
  width: number;
  height: number;
  widthMm: number;
  /** Its first phôi (the blank piece), when it has one. */
  blankUrl: string | null;
  blanks: number;
}

/** GET base-products — each with what the list shows. */
export interface CtBaseProductRow extends CtBaseProduct {
  template: CtBaseProductTemplate | null;
  priceTable: CtPriceTable | null;
  /** Products made on it. */
  products: number;
  /** Their mockups. */
  mockups: number;
  /** The newest product mockup, for the card. */
  mockup_url: string | null;
}

/** One product made on a base product (its page lists them, with their mockups). */
export interface CtBaseProductUse {
  id: string;
  name: string;
  artwork: { id: string; name: string } | null;
  shopify: boolean;
  mockups: CtAsset[];
}

/** GET base-products/:id */
export interface CtBaseProductDetail {
  base: CtBaseProductRow;
  uses: CtBaseProductUse[];
}

/** One product of a fulfiller's catalog, as the Import dialog lists it. */
export interface CtFulfillCatalogItem {
  catalogId: string;
  title: string;
  image: string | null;
  /** Lowest base cost, USD. */
  cost: number | null;
  /** Printbelle tells these in the list; Merchize only once imported. */
  variants: number | null;
  printArea: { width: number; height: number } | null;
  /** A flexi2 base already made from this product (never imported twice). */
  existing: { id: string; name: string } | null;
  /** The Notion price table its name fits — the new base gets it; null = left empty. */
  priceTable: { id: string; name: string } | null;
}

/**
 * Which catalog products the Import dialog lists: every one (those already made into a base at the bottom of each
 * page), only those not imported yet, or only the imported ones (read from flexi2's own bases, no fulfiller call).
 */
export type CtFulfillCatalogFilter = "all" | "new" | "imported";

/** GET base-import/catalog?provider=&q=&page=&filter= */
export interface CtFulfillCatalogPage {
  provider: CtFulfillProvider;
  filter: CtFulfillCatalogFilter;
  items: CtFulfillCatalogItem[];
  total: number;
  page: number;
  perPage: number;
  /** How many products of this fulfiller already have a flexi2 base. */
  importedCount: number;
}

/** GET base-import/teeinblue — whether flexi2 holds a working Teeinblue login (needed for Merchize). */
export interface CtTeeinblueStatus {
  connected: boolean;
  /** Who the login acts for (the Teeinblue account's shop). */
  account: string | null;
  /** When the session cookie runs out unless used (each call renews it; a daily keep-alive runs). */
  expiresAt: string | null;
  error: string | null;
}

/** POST base-import/import */
export interface CtBaseImportBody {
  provider: CtFulfillProvider;
  catalogId: string;
  /** The catalog's own title (the dialog's card): Merchize through an existing Teeinblue base would otherwise be named
   * after that base (the team's campaign title). */
  title?: string;
}

export interface CtUpdateProductBody {
  name?: string;
  /** The product's SKU, typed any way (lib/sku.ts normalizeSku); "" / null = none. Refused when off n0x-POD-yyy or another product has it. */
  sku?: string | null;
  status?: CtProductStatus;
  main_asset_id?: string | null;
  thumbnail_url?: string | null;
  notes?: string;
  /** Design samples only (CtProductConfig.samples) — merged into the stored config. */
  samples?: CtSelection;
  /** A "product" row: move it to another base product. */
  base_product_id?: string;
  /** Mockup order + the unticked ones (CtProductConfig.mockupOrder / mockupOff) — merged into the stored config. */
  mockupOrder?: string[];
  mockupOff?: string[];
  /** The Deploy page's Lưu nháp (CtProductConfig.deployDraft, savedAt set by the server); null = drop it. */
  deployDraft?: Omit<CtDeployDraft, "savedAt"> | null;
  /** CtProductConfig.customerNote */
  customerNote?: CtCustomerNote;
  /** CtProductConfig.customerPhoto */
  customerPhoto?: CtCustomerPhoto;
  /** CtProductConfig.adsPick — refused (400) on a product not deployed. */
  adsPick?: boolean;
}

/** POST products/:id/multi-photo */
export interface CtMultiPhotoBody {
  on: boolean;
}

export interface CtSaveDesignBody {
  regions: CtRegion[];
  items: CtRegionItem[];
  config: CtProductConfig;
}

export interface CtUpdateAssetBody {
  name?: string;
  /** Variants only: move the option into another group (sub asset). */
  parent_id?: string | null;
  sort_order?: number;
  /** Shallow-merged into the stored meta. */
  meta?: CtAssetMeta;
}

export interface CtAiModelOption {
  id: string;
  label: string;
  supportsTransparent: boolean;
  maxReferences: number;
}

export interface CtAiProviderInfo {
  id: CtAiProviderId;
  label: string;
  configured: boolean;
  models: CtAiModelOption[];
}

/** What the server can do for customer photos (GET ai/photo). */
export interface CtPhotoCapabilities {
  /** An AI provider is configured. */
  ai: boolean;
  /** Subject cut-out works (FAL_KEY matting, or the AI fallback). */
  cutout: boolean;
  /** AI styles can run (FAL_KEY is set). */
  aiStyles: boolean;
  /** Face styles can run (CT_FACE_DETECT_URL, services/face-detect). */
  faceDetect: boolean;
}

export interface CtApiError {
  error: string;
}

/**
 * 202 body of a POST sent with `?async=1` that is still running after a few seconds (server/jobs.ts): ask `poll`
 * (GET) until it answers something else — that is the POST's own response.
 */
export interface CtJobPending {
  ctJob: string;
  poll: string;
}

// ---------------------------------------------------------------------------
// Category history (migration 010): saves (older rows also hold AI revisions)
// ---------------------------------------------------------------------------

export type CtCategoryHistoryEvent = "revise" | "save";

/** The category state a history row records. */
export interface CtCategorySnapshot {
  name: string;
  spec: string;
  rules: CtCategoryRules;
}

export interface CtCategoryHistoryEntry {
  id: string;
  category_id: string | null;
  user_id: string | null;
  event: CtCategoryHistoryEvent;
  /** Revise: what the editor said was wrong. */
  note: string;
  /** Revise: the new reference photos (public urls). */
  ref_urls: string[];
  /** Revise: the result images the editor looked at, in their numbered order. */
  image_urls: string[];
  /** Revise: the category before. Save: { revision_id }. */
  input: Partial<CtCategorySnapshot> & { revision_id?: string | null };
  /** Save: the saved category. Revise (older rows): the AI's plan as it was then. */
  result: CtCategorySnapshot | Record<string, unknown>;
  model: string;
  created_at: string;
}

// ---------------------------------------------------------------------------
// Agent tasks (migration 011): work done by the @flexiprint agent on agent_ide
// ---------------------------------------------------------------------------

/** content = "Tạo content với FlexiPrint" of the Deploy page (input.content, result CtContentResult). */
/** char = a step of a v2 bộ nhân vật (input.char, result CtCharTaskResult — types/char.ts). */
/** mockup = a mockup photo the image model refused (safety): @flexiprint rewrites its prompt and draws it again
 * (input.mockup, result CtMockupFixResult). */
/** base_preview = a product base whose store preview hides part of the artwork / looks wrong: @flexiprint measures it,
 * draws new preview photos (base-scenes) and recommends one (input.basePreview, result CtBasePreviewResult). */
/** (Older rows may hold the removed kinds create / revise / pack_image; they are no longer listed or run.) */
export type CtAgentTaskKind = "content" | "char" | "mockup" | "base_preview";

/** waiting = the agent asked the editor something (ask_user) and ended its turn until they answer. */
export type CtAgentTaskStatus = "pending" | "running" | "waiting" | "done" | "failed" | "cancelled";

export interface CtAgentTaskProgress {
  at: string;
  text: string;
  /** Images to show with the line. */
  images?: string[];
  /** note = the agent's own line (report_progress); run = an image made; question / answer = ask_user; inject = the
   * editor's "Gửi chen" while the agent works. */
  kind?: "note" | "run" | "question" | "answer" | "inject";
}

/** Something for @flexiprint to read while it works on a bộ (ct_agent_inbox, migration 028): the editor's "Gửi chen"
 * (message) or a change they made by hand in the editor (edit). */
export interface CtAgentInboxRow {
  id: string;
  project_id: string;
  task_id: string | null;
  user_id: string | null;
  kind: "message" | "edit";
  text: string;
  attachments: CtCharChatAttachment[];
  created_at: string;
  seen_at: string | null;
}

/** An option the agent offers in a question. */
export interface CtAgentQuestionOption {
  label: string;
  description: string;
}

/** A question the agent asked the editor mid-task (migration 014). */
export interface CtAgentQuestion {
  id: string;
  question: string;
  options: CtAgentQuestionOption[];
  /** Several options may be picked. */
  multi: boolean;
  /** A typed answer is accepted (besides or instead of the options). */
  allow_text: boolean;
  asked_at: string;
  answer: { choices: string[]; text: string; at: string } | null;
}

/** A studio run an agent task started (migration 013; the studio is gone — older rows only). */
export interface CtAgentTaskRun {
  run_id: string;
  recipe: string;
  /** What it made, for the editor ("vật liệu: police car"). */
  label: string;
  status: "queued" | "running" | "done" | "error";
  started_at: string;
  finished_at: string | null;
  asset_ids: string[];
  error: string;
}

/** What a task hands over. The category fields are left over from the removed category tasks (sent empty). */
export interface CtAgentTaskInput {
  category: CtCategorySnapshot & { id: string | null };
  note: string;
  images: Array<{ url: string; label: string }>;
  refUrls: string[];
  /** content: the product to write the Shopify title + description for. */
  content?: CtContentTaskInput;
  /** char: the bộ nhân vật and the step the agent does for it. */
  char?: CtCharTaskInput;
  /** mockup: the refused mockup job whose prompt the agent rewrites. */
  mockup?: CtMockupTaskInput;
  /** base_preview: the product base whose preview photo the agent redraws. */
  basePreview?: CtBasePreviewTaskInput;
  /** Fingerprint of the agent's MCP tool list when the task was made: the agent_ide session fixes its tool list when it
   * starts, so a task after a deploy that changed the tools opens a fresh session instead of continuing the old one. */
  mcpTools?: string;
}

/**
 * A content task: title + description for the product's Shopify page. Every content task of a product is one
 * conversation with the agent (its earlier requests and results come with get_task), so "ngắn hơn", "giữ title cũ"
 * continue the last version.
 */
export interface CtContentTaskInput {
  productId: string;
  productName: string;
  /** What the editor wants (tone, keywords, length…); may be empty. */
  request: string;
  /** Title / description as the Deploy page has them now (the base of an edit). */
  title: string;
  descriptionHtml: string;
  /** What the customer personalizes (lib/option-audit.ts lines), the price table, product type. */
  facts: string[];
  /** Product photos (mockups) the agent can look at. */
  imageUrls: string[];
}

export interface CtContentResult {
  summary: string;
  title: string;
  descriptionHtml: string;
  /** As CtCharTaskResult.reply / proposal: the agent's whole last message on agent_ide. */
  reply?: string;
  proposal?: string;
}

/**
 * A mockup task (asked 2026-11-12): a mockup job of a product the image model refused ("rejected by the safety system")
 * — the agent reads the prompt and the reference picture, rewrites the prompt and draws the same job again
 * (MCP retry_mockup). Filled on the server from the job row, not from the browser.
 */
export interface CtMockupTaskInput {
  productId: string;
  productName: string;
  /** The ct_pack_images row of the job. */
  jobId: string;
  /** The scene line the editor wrote. */
  scene: string;
  /** The prompt that was refused, and the model's answer. */
  prompt: string;
  error: string;
  /** The front picture (the print on the phôi) the model draws from. */
  refUrl: string;
  /** What the editor added (may be empty). */
  request: string;
}

export interface CtMockupFixResult {
  summary: string;
  /** The prompt the job was drawn again with. */
  prompt: string;
  jobId: string;
  reply?: string;
  proposal?: string;
}

/** A base_preview task: the base, and what the editor wants of its preview (place, mood, "đặt luôn"…; may be empty). */
export interface CtBasePreviewTaskInput {
  baseId: string;
  baseName: string;
  request: string;
}

export interface CtBasePreviewResult {
  summary: string;
  /** The scene it recommends (in the base's previewScenes); "" = none good enough. */
  sceneId: string;
  /** It also set that scene as the base's preview (the editor asked for it). */
  applied: boolean;
  reply?: string;
  proposal?: string;
}

export interface CtAgentTask {
  id: string;
  user_id: string | null;
  category_id: string | null;
  kind: CtAgentTaskKind;
  status: CtAgentTaskStatus;
  input: CtAgentTaskInput;
  progress: CtAgentTaskProgress[];
  runs: CtAgentTaskRun[];
  questions: CtAgentQuestion[];
  result: CtContentResult | CtCharTaskResult | CtMockupFixResult | CtBasePreviewResult | null;
  error: string;
  agent_job_id: string;
  agent_session_id: string;
  created_at: string;
  updated_at: string;
  finished_at: string | null;
}

/** GET ai/agent-status: is the @flexiprint agent configured and answering. */
export interface CtAgentStatus {
  configured: boolean;
  online: boolean;
  /** The agent's card (name, title) when online. */
  name: string;
  error: string;
}

/**
 * A photo of the thư viện ảnh mockup (ct_pack_images, migration 015): uploaded by hand. Older rows were made by AI
 * (source "ai": description, prompt, refs… kept as they are).
 */
export interface CtPackImage {
  id: string;
  user_id: string | null;
  name: string;
  source: "upload" | "ai";
  status: "running" | "done" | "failed";
  url: string | null;
  storage_path: string | null;
  mime: string | null;
  width: number | null;
  height: number | null;
  /** AI: what the editor asked for. */
  description: string;
  /** AI: the prompt FlexiPrint wrote and the model drew. */
  prompt: string;
  /** AI: reference photo urls. */
  refs: string[];
  aspect: string;
  model: string;
  error: string;
  /** The @flexiprint task that made it (migration 016). */
  task_id: string | null;
  /** The photo it was edited from. */
  parent_id: string | null;
  /** Background cut out (a layer). */
  transparent: boolean;
  /** In the library — an agent's draft is not until it submits it. */
  listed: boolean;
  /** The bộ ảnh it was made in. */
  collection_id: string | null;
  created_at: string;
  updated_at: string;
}

// ---------------------------------------------------------------------------
// Bảng giá + Deploy sản phẩm lên Shopify (migration 018; lib/pricing.ts, server/shopify.ts)
// ---------------------------------------------------------------------------

/**
 * One price of a price table (2026-11-24: the table holds prices only, the product base holds the variants): the
 * price of ONE piece of the variant whose option values are `values`, in the base's option order
 * (["Plush Blanket", "30 x 40 inches"]); [] = the one price of a product without options.
 */
export interface CtPriceRow {
  id: string;
  values: string[];
  price: number;
  /** Struck-through price of one piece; null = none (a pack discount still shows the undiscounted total). */
  compareAt: number | null;
}

/** One pack ("Buy More Save More"): `qty` pieces, each a different design, `discountPct` off the size price. */
export interface CtPricePack {
  id: string;
  qty: number;
  /** Shown on the storefront card ("2 PCS"). */
  label: string;
  discountPct: number;
}

/** A hand-set cell of the Size × Pack grid (total for the pack), over the computed one. */
export interface CtPriceCellOverride {
  price?: number;
  compareAt?: number | null;
}

/**
 * A named price table — PRICES only (2026-11-24). The product base says which variants exist (config.options, e.g.
 * Material × Size); each variant takes the row whose values match it, × each pack ("Buy More Save More", the last
 * Shopify option) priced at the pack's TOTAL. Tables are shared: rows other bases need are simply not used.
 */
export interface CtPriceTableConfig {
  /** Option names the rows' values are for — used only when a base has no options of its own (lib/pricing). */
  optionNames: string[];
  rows: CtPriceRow[];
  /** Shopify option name of the packs ("Buy More Save More (Different Designs)"). */
  packLabel: string;
  /** What one design of a pack is called on the storefront ("Ornament" → tabs "Ornament 1…6"). */
  itemLabel: string;
  packs: CtPricePack[];
  /** "<rowId>:<packId>" → hand-set cell. */
  overrides: Record<string, CtPriceCellOverride>;
}

export interface CtPriceTable {
  id: string;
  user_id: string | null;
  name: string;
  config: CtPriceTableConfig;
  created_at: string;
  updated_at: string;
}

export interface CtPriceTableBody {
  name: string;
  config: CtPriceTableConfig;
}

/** One computed cell = one Shopify variant. */
export interface CtPriceCell {
  /** The variant's option values (base option order), without the pack. */
  values: string[];
  /** The price row it takes; null = the table has no price for it (missing). */
  row: CtPriceRow | null;
  pack: CtPricePack | null;
  qty: number;
  /** Total of the pack. */
  price: number;
  compareAt: number | null;
  /** price / qty. */
  unit: number;
  overridden: boolean;
  missing: boolean;
}

/**
 * Metafield customize_tool.pricing (json) of a deployed product — how flexi2-product.liquid tells the pack option
 * from the others and how many designs each of its values holds.
 */
export interface CtShopifyPricing {
  schema: 1;
  sizeOption: string | null;
  packOption: string | null;
  itemLabel: string;
  /** Pack option value → number of designs. */
  packs: Record<string, number>;
}

export type CtShopifyStatus = "ACTIVE" | "DRAFT" | "ARCHIVED";

/** ct_products.shopify: the product's Shopify product (migration 018). */
export interface CtShopifyLink {
  /** gid://shopify/Product/… */
  productId: string;
  handle: string;
  title: string;
  status: CtShopifyStatus;
  priceTableId: string | null;
  /** Our asset id → Shopify media id (product images made from mockups). */
  media: Record<string, string>;
  deployedAt: string;
  templateVersion: number;
  /** The tags this deploy put on by itself (lib/auto-tags.ts): SKU, staff code, col_<handle>; the next deploy takes stale ones off. */
  autoTags?: string[];
  url: string;
  adminUrl: string;
}

export interface CtDeployBody {
  priceTableId: string;
  title: string;
  descriptionHtml: string;
  status: CtShopifyStatus;
  vendor: string;
  productType: string;
  tags: string[];
  /** Product images, in order: mockup / tổ hợp asset ids of this product. */
  mediaAssetIds: string[];
  /** Deploy onto this existing Shopify product (gid) instead of the linked one / a new one. */
  shopifyProductId?: string | null;
  /** Custom collections (gids) the product joins. */
  collectionIds: string[];
  /** The breadcrumb's collection (one of collectionIds); null = the theme's default. */
  primaryCollectionId: string | null;
  /** CtProductConfig.customerPhoi to store before publishing; absent = keep the product's. */
  customerPhoi?: boolean;
  /** CtProductConfig.customerNote to store and put on the product page; absent = keep the product's. */
  customerNote?: CtCustomerNote;
  /** CtProductConfig.customerPhoto to store and put on the product page; absent = keep the product's. */
  customerPhoto?: CtCustomerPhoto;
  /** Images added by hand on Shopify (not FlexiPrint mockups) to take off; the rest of those stay after the mockups. */
  removeShopifyMediaIds?: string[];
}

export interface CtShopifyCollection {
  id: string;
  title: string;
  handle: string;
  /** Rule-based: a product joins by having what the rules ask (a tag, a product type), not by hand. */
  smart: boolean;
  /** A smart collection's rules ([] for a manual one). */
  rules: CtShopifyCollectionRule[];
  /** Any rule is enough (true) or all of them (false). */
  disjunctive: boolean;
}

export interface CtShopifyCollectionRule {
  /** TAG, TYPE, VENDOR, TITLE… (Shopify CollectionRuleColumn). */
  column: string;
  /** EQUALS, NOT_EQUALS, CONTAINS… */
  relation: string;
  condition: string;
}

export interface CtDeployResponse {
  product: CtProduct;
  publish: CtPublishResponse;
  shopify: CtShopifyLink;
  /** Staff preview of the product page (works while the store has a password; expires after a while). */
  previewUrl: string | null;
  warnings: string[];
}

/** POST products/:id/deploy/auto (the product list's bulk Deploy): deployed, or skipped with what it lacks. */
export interface CtAutoDeployResult {
  ok: boolean;
  /** What blocks the deploy (Vietnamese); [] when it ran. */
  missing: string[];
  /** The deploy itself failed. */
  error?: string;
  url?: string;
  warnings?: string[];
  product?: CtProduct;
}

/** A Shopify product as the Deploy page shows it (prefill, "link an existing product"). */
export interface CtShopifyProductSummary {
  id: string;
  title: string;
  handle: string;
  status: CtShopifyStatus;
  descriptionHtml: string;
  vendor: string;
  productType: string;
  tags: string[];
  /** Its page on the store: the live url once published, until then Shopify's preview url. */
  storeUrl: string | null;
  options: Array<{ name: string; values: string[] }>;
  variantsCount: number;
  imageUrl: string | null;
  /** Every image on the Shopify product, in its order (id = gid://shopify/MediaImage/…). */
  media: Array<{ id: string; url: string | null }>;
  /** customize_tool.product_id on it (another FlexiPrint product may own it). */
  ctProductId: string | null;
  collectionIds: string[];
  /** customize_tool.breadcrumb_collection. */
  primaryCollectionId: string | null;
}

/**
 * A Shopify store FlexiPrint sells on (ct_stores, migration 032). Artworks and products belong to one; product bases,
 * price tables and the library are shared by all.
 */
export interface CtStore {
  id: string;
  name: string;
  /** xxx.myshopify.com — the Admin API host. */
  shopDomain: string;
  /** The public site, e.g. https://cherivia.com. */
  publicUrl: string;
  /** The app's credentials are set on the server (env) — without them deploys to the store fail. */
  configured: boolean;
}

/** One storefront Add to cart (migration 053, server/carts.ts). */
export interface CtCart {
  id: string;
  product_id: string;
  store_id: string | null;
  product_name: string;
  sku: string | null;
  /** One per design; "" where that upload failed. */
  preview_urls: string[];
  print_urls: string[];
  /** The server draws the print file: pending / done / failed (print_error = why); null = made on the customer's phone. */
  print_status?: "pending" | "done" | "failed" | null;
  print_error?: string | null;
  /** The line-item properties as sent to the cart, [name, value]. */
  properties: Array<[string, string]>;
  page_url: string | null;
  ip: string | null;
  created_at: string;
  store: Pick<CtStore, "id" | "name" | "shopDomain" | "publicUrl"> | null;
}

/** GET carts / carts-feed. */
export interface CtCartList {
  carts: CtCart[];
}

/** GET stores. */
export interface CtStoreList {
  stores: CtStore[];
  /** The store the signed-in user works on now (the /dashboard switch). */
  current: string;
}

export interface CtShopifyInfo {
  configured: boolean;
  shop: { name: string; domain: string; currency: string; moneyFormat: string } | null;
  /** The linked product as it is on Shopify now (null: none / deleted there). */
  product: CtShopifyProductSummary | null;
  error?: string;
  /** Other products with the same SKU (server/sku-twins.ts) — the Deploy page blocks on it. */
  skuTwins?: Array<{ id: string; name: string }>;
}

import type { CtCharChatAttachment, CtCharProject, CtCharTaskInput, CtCharTaskResult } from "./char";
import type { CtProductPrint } from "./print";
export * from "./char";
export * from "./print";
