/**
 * The FlexiPrint system as MCP resources — what the @flexiprint agent has to know to work on the web app's tasks.
 */

import { LAYER_RULES } from "./layer-rules";

export interface CtMcpResource {
  uri: string;
  name: string;
  description: string;
  text: () => string;
}

const OVERVIEW = `# FlexiPrint — personalized print-on-demand products

FlexiPrint turns clipart and customer photos into physical products (clear acrylic ornaments, keychains, visor
clips…) sold on Shopify. Editors work in the web app; you (the @flexiprint agent) work on the same data through
this MCP. Everything you read here is live production data.

## Records
- CATEGORY (ct_clipart_categories): a folder of the clipart library (name, parent, sort order). Older categories
  also carry a spec and rules (details, reference / product photos) from when cliparts were drawn by AI.
- CLIPART (ct_assets, library = product_id null): an ORIGIN ("gốc", role main/sub) of a category; its children
  are variants ("đa sắc", recolours) and renditions (material versions: meta.material = the material preset id,
  meta.materialVersion = a version's label, e.g. "có dây"). Editors upload all of them by hand.

## Product base · Artwork · Sản phẩm (since 2026-11-07, like Teeinblue Product Base / Artwork / Campaign)
- PRODUCT BASE (list_base_products): the blank product sold — name = kind of product (Acrylic Ornament 1 side,
  Glass Ornament 1 side, Ceramic Ornament 2 sides, Poseable Doll), its VARIANTS (options = the rows of buttons on
  Shopify, ≤ 3 with the pack: two kinds of blanket in 3 sizes = Material [2] × Size [3], never 6 glued "sizes"), its
  Notion price table (PRICES only: one per combination + the packs), Shopify product type, print areas, and (since 2026-11-08) the WHOLE physical piece: its khuôn in,
  how it is cut (fixed khuôn / along the art + border mm / flat), the silhouette in the print file, the phôi or the
  preview background. No design.
- ARTWORK (ct_products kind "artwork"): ONE whole design — every version, layer, option. Its canvas is the print
  area of the base it was made for; it holds NO khuôn and NO phôi: it is viewed on a base (base_product_id = "Xem
  trên base") which lays its khuôn / phôi / cut on it, and can be used on any other base. A finished bộ (drawn,
  imported) gives clipart + its artwork; char_add_product, create_artwork_product and import builds make artworks.
  An artwork is never deployed.
- SẢN PHẨM (kind "product"): what is sold = an artwork + a product base (make_product_from_artwork). It keeps a
  snapshot of the artwork (later artwork edits never reach it; the editor updates by hand) with the base laid on it
  (khuôn layer, phôi, silhouette — re-laid when the base changes), takes variants + price + product type from its
  base, and has its own title (theme), placement in the khuôn, mockups and Shopify link. make_product_mockups,
  check_deploy and deploy_product work on the PRODUCT id.
- STORES (since 2026-11-10): several Shopify stores (CHERIVIA, Caridora…). Product bases, price tables and the library
  (bộ clipart, khuôn, phôi, fonts, AI styles) are SHARED; every artwork and product belongs to ONE store. A new
  artwork lands in the store its owner picked on /dashboard (nothing to pass); a product made from an artwork is on
  the artwork's store, and deploy_product always sends it to the product's own store.

## Tools
Two callers. The @flexiprint agent (task_id from the web app's message on every task tool). A signed-in editor
through the local MCP "flexiprint" (integrations/flexiprint, since 2026-11-17): every tool too, on their own
artworks / products / sets (admins: all) — product, base and deploy tools WITHOUT task_id; a bộ nhân vật through a task
of its own (char_create_set for a new set, char_open_task for an existing one → task_id), finished with submit_result.
Local tools of that MCP: flexiprint_import (a bộ folder on the machine), flexiprint_upload_image (a picture → url),
flexiprint_save_files (urls → a folder).
- Library reads: list_categories, get_category, list_cliparts, get_history, view_image.
- Tasks from the web app: get_task, report_progress, ask_user, submit_result, fail_task.
- v2 bộ nhân vật: the char_* tools (see flexiprint://guide/layer-rules). Chat requests (step "chat", the sticky chat
  of the set's page, any tab, with screenshots): char_update_brief, char_cut, char_status besides
  the master / edits tools; char_approve_master (only when the editor hands you the whole set), char_draw_backdrops
  and char_remake_product for step 4 — get_task gives the whole set.
- Bases: list_base_products (print area, khuôn, cut, preview photo, variants + price); create_base_product (a new base: image_url = its fixed picture, required —
  with its options (variants) and its price table (prices) given APART + mockup prompts / reference pictures / size
  charts — no khuôn needed for a piece not cut to shape), ONLY when no base of that kind exists. Creating a base, or
  changing its options / prices, ALWAYS goes through the user: the first call saves nothing and answers a preview +
  confirm_token — show the option rows, variant count and prices, ask, and only on their yes call again with the
  same arguments + confirm_token. Unsure how the kind of product splits into options → ask before the first call; any change to an existing base (name, price, description, khuôn, prompts) is
  update_base_product on the same id — never a new base.
  Size charts (get/set_base_mockup_prompt size_charts) go up after the mockups on every deploy of the base's products.
- Artworks: create_artwork_product {base_product_id} / set_artwork_layers / check_artwork (an artwork laid out from
  library cliparts on a base's print area), set_artwork_base (the base it is viewed on), render_artwork (on its base:
  guides, or the print file with chosen options), list_product_options, make_version_phoi → version_phoi_status (the
  customer's preview photo per version on an acrylic base; an import folder's own preview is kept, never redrawn).
  A photo layer with "input": "name" (the customer types, the AI style draws it): its "label" is the field's label,
  "placeholder" its hint, "max_chars" its length (default 12, max 40 — a whole line like "The Montgomery Family" needs
  ~30). Changed on the artwork → sync the product, deploy again.
- Products: make_product_from_artwork {artwork_id, base_product_id} → make_product_mockups → wait_product_mockups →
  check_deploy → deploy_product, all on the PRODUCT id. Title / description / tags / collections / customer note box
  known ahead → give them to make_product_from_artwork or save_deploy_draft (= the Deploy page's Lưu nháp): after the
  mockups the editor only presses Deploy, and deploy_product {product_id} alone uses them. Tags you give = hand-typed
  only: every deploy adds the auto tags itself — the SKU lower case (n06-pod-126), the staff code = its first part
  (n06), col_<collection handle> per collection — and takes off the last deploy's stale ones (check_deploy autoTags).
  Customer options (names, photos, note box) are not tags: they go as metafields.
  PLAIN PAGE ("bỏ preview, thành sản phẩm thường, chỉ thêm ô cho khách nhập chữ" — like n06-POD-25, asked 2026-11-28):
  the design itself must have nothing for the customer — one version, no photo zone, no text the customer types, no
  layer with 2+ pictures to pick. Then every deploy makes the Shopify page plain (no preview, no flexi2 call) and puts the
  print file of the fixed design on every order; a designer makes the real print by hand from the note. Steps, all MCP:
  1. list_product_options {product_id} → the photo / text layers to drop (a fixed text the customer cannot change may stay).
  2. On the ARTWORK (product's artwork link; list_artwork_products shows it): get_product_design → save_product_design with
     regions = the same list minus those layers (items of the kept ones only) → sync_product_from_artwork {product_id}
     (every product of that artwork follows; one product only → do the same save_product_design on the product itself).
  3. check_deploy {product_id}: template.plain must be true (false = something is still left for the customer — read
     template.versions[].fields). Rewrite description_html when it tells the customer to upload a photo / type a name.
  4. deploy_product {product_id, customer_note: {enabled: true, label: "Type Your Name", placeholder: "Melissa",
     required: true, max_chars: 12}, description_html} — ask the user before deploying an ACTIVE product. The mockups stay.
     The customer must still send a photo ("chỉ cho khách up ảnh, không gen gì" — Trang 2026-11-30): add
     customer_photo: {enabled: true, label: "Your pet's photo", required: true, max_photos: 1..10 (default 1), exact_count: true = exactly that many photos before Add to cart} — set it already on the ARTWORK
     (create_artwork_product / set_artwork_layers customer_photo, copied to every product made after) or on a product; an upload
     button on the page (several photos when max_photos > 1, links one per line in the order), the photo kept as it is (no AI, no preview), its link in the order line; the shop's mockups are all the customer sees.
  Back to customizable: put the layers back the same way and deploy again.
  list_artwork_products (an artwork's products, outdated ones) → sync_product_from_artwork updates an outdated one in place (never a new product).
- Change / remove (every step): update_base_product / delete_base_product, list_price_tables / delete_price_table,
  set_artwork_layers (an artwork) / delete_product (artwork or product), update_product (name, status, move base,
  mockup order / off), delete_mockup, set_shopify_status (ACTIVE / DRAFT / ARCHIVED), delete_shopify_product.
  Deleting anything, or putting a product ACTIVE: ask the user first.
- Mockup prompts: kept on the PRODUCT BASE (get_base_mockup_prompt / set_base_mockup_prompt — scenes, the sentence
  around each scene, reference pictures; only the base's maker or an admin edits). A product's own prompt BLOCKS win over
  the base's scenes — one block = one photo = {prompt, refs}, its refs sent with that prompt only (picture 2, 3…; none =
  the base's): the editor's Mockups blocks, make_product_mockups save_blocks (or refs inside a scene of mockups),
  make_product_from_artwork mockup_blocks. Read / change ONE product's prompt without drawing:
  get_product_mockup_prompt / set_product_mockup_prompt (blocks; shared_refs = its own "Ảnh tham chiếu chung" in place
  of the base's refs — drop / add / replace pictures for that product only, shared_refs_from_base = back to the base's).
- Khuôn in (the base's physical shape, rarely touched): list_print_templates / get_print_template; create_print_template
  (from the piece's REAL size, only when none fits), add_template_blank / set_template_blank (a phôi photo of a khuôn:
  which is first, where the sheet sits), delete_print_template (one made by mistake; refused while used).

## Studio 3D (since 2026-12-14, being built)
- A STUDIO is a Blender scene (kind room, or prop = only a bed / sofa / rack) shared by everyone; a product base uses
  one or more (set_base_studios — the whole list, in order). A SHOT is a saved camera on a studio (save_studio_shot:
  position + target in Blender metres, Z up, lens mm, aspect width/height, seed = how the blanket falls). Its Blender
  template is rendered ONCE (status new → pending → rendering → ready), then every design is laid on it and ChatGPT
  redoes the light. Changing a shot's camera or seed sets it back to new.
- Tools: list_studios {base_product_id?}, get_studio, create_studio, update_studio, delete_studio (ask first),
  save_studio_shot, update_studio_shot, delete_studio_shot (ask first), set_base_studios.
- Render queue (since 2026-12-14): render_studio_shot {studio_id, shot_id} queues the shot's Blender template on the
  render machine (next-pc-02, one heavy job at a time; machine off = the job waits) → wait_render_job / get_render_job
  / list_render_jobs / cancel_render_job. Done → the shot is "ready" and its template files are on get_studio.
  build_studio_scene {studio_id} builds the studio's .blend + light .glb (web viewer) from its config; do it once
  after create_studio. Web: the product base page → "Studio 3D" — orbit the room, "Lưu góc" = save_studio_shot.
- Studio mockup (since 2026-12-14): studio_mockup {studio_id, shot_id (ready), product_id, relight?} lays the
  product's design on the shot's template (the Blender frame, exact) and — by default since 2026-12-18, every path
  (UI, API, MCP, quick) — GPT redraws that frame as a real photo with the fabric of the product's base (fleece,
  fleece & sherpa, woven prompts in lib/studio-prompts.ts; chúa thượng: «mọi đường 3D đều phải là AI dựng từ khung
  blender»). relight: false = Blender frame only, a free check. Mockups "Studio 3D · <shot>" + "… · ánh sáng GPT".
  Web: base page → Studio 3D → a ready shot → "Dán design". wait_render_job → result.mockup / relight_url.
  A loose design (not a product yet): studio_mockup {studio_id, shot_id, design_url} — the picture stays on the job.
  Try first (since 2026-12-15, the product page → "Mockup Studio 3D"): studio_mockup {…, product_id, trial: true,
  relight: true, prompt?} → Blender + GPT pictures on the job only; studio_relight_again {job_id, prompt} redoes GPT;
  adopt_studio_trial {job_id, pick: blender|relight} puts one into the product's mockups. Relight prompt levels:
  prompt (this try) → the shot's relight_prompt (update_studio_shot) → the base's fabric prompt → system default. Each GPT picture = 1 quota call.
  Since 2026-12-18 the relit picture is the GPT picture AS IS (chúa thượng: real fabric, design barely drifts) — no
  Blender paste. studio_repaste_relight {job_id} (no GPT, free) turns an older pasted picture into the plain GPT one;
  {job_id, mode: "paste"} pastes the Blender print face over it instead — only when the AI misspelt text or bent the
  design. Product mockups made from the old picture are updated in place.
  Shots on a product (since 2026-12-15): get_product_shots {product_id} = base (inherited from the base's studios) +
  pinned; set_product_shots {product_id, shot_ids} pins any ready shot (list_ready_shots) — no base link needed.
  duplicate_studio_shot {studio_id, shot_id, name?} copies a shot (template reused) to keep your own prompt on it.
  camera.macro: true = "Cận chất liệu" (very close shot: Blender makes the fleece grain bigger). camera.up = the frame's up (roll). Keep it when copying a camera; omit it only for a fresh camera you made.
- Studio video (since 2026-12-14): words, never keyframes. plan_camera_move {studio_id, from_shot, kind | text,
  to_shot?, seconds?, fps?, amount?} → the plan + first/last camera; tell the user what it will do, then
  render_camera_move (same args + product_id? resolution?) → job; wait_render_job → result.files.video (mp4, EEVEE,
  24 fps default; ~1 s a frame, so keep clips short: 3–6 s). Kinds: push_in, pull_out, pan, orbit, truck («đi ngang /
  trượt máy ngang», amount metres, + left − right), crane_up, crane_down, between (from_shot → to_shot).
  Several moves → ONE mp4: make_studio_video {scenes: [{studio_id, shot (name ok), kind|text, seconds}], product_id?,
  xfade? (0.4 s soft cross-fade)} → job kind montage. quality "depth" on either (or «Chiều sâu» on the web) = Cycles,
  f/0.7 focus on the print object + thin neutral mist: more depth, 4.4–8 s a frame at 960 px (EEVEE ~0.6 s) — a 4 s clip ≈ 7–13 min; use for finals.
  Web: Studio 3D → "Video" → Xem thử (preview in the 3D viewer) → Quay video.
  Camera numbers are BLENDER coordinates (Z up, metres); the viewer converts from glTF (Y up) itself.
  Laying designs, relight and camera moves for video come next (not yet).
- Versions + files + the studio agent (since 2026-12-15): every build / upload / agent run is a VERSION of the studio
  (list_studio_versions; restore_studio_version {studio_id, n} goes back — shots keep the render made on that version,
  others go back to new). source script = built from parameters (build_studio_scene), upload = a .blend put in
  (upload_studio_blend {url, studio_id? | name, print_object?, print_material?}), agent = the studio agent built it:
  design_studio {description, model?, name?} (new studio, ANY product: the description names the product, its size,
  where it sits, the light — no fixed blanket fields) / redesign_studio {studio_id, description, model?} (next version).
  The agent reports the print mesh / material; the studio follows it. Product page tries: list_render_jobs
  {product_id}, adopt_studio_trial, dismiss_studio_trial, studio_relight_again; prompt: get_studio_relight_prompt. The agent only builds Blender scenes, takes up to ~45 min, one try; model = what the
  user names: opus (default) | fable | sol | astra | swe-2. A file studio (upload / agent) is not rebuilt from
  parameters. A studio used by a base: duplicate_studio first, then change the copy (unless told otherwise).
- Subject and scene (since 2026-12-16): an agent studio has two parts — SUBJECT (the printed product: mug, blanket,
  pillow) and SCENE (room, furniture, light, cameras). «Chủ thể mới» = design_studio {scene_from: studio, description
  of the product}; «Bối cảnh mới» = design_studio {subject_from: studio, description of the scene: «trải trên sàn»,
  «treo thẳng lên tường»}; «Ghép» A's product × B's scene = compose_studio {subject_from, scene_from}; «Sửa chủ thể /
  Sửa bối cảnh / Sửa tự do» = redesign_studio {target: subject | scene | both}. Version meta: parts {subject, scene:
  objects, mb, url} and unchanged {scene|subject} — false means the kept part changed (the job failed). Tell the user
  «bối cảnh giữ nguyên ✓» etc.
- «Làm cho xong»: studio_quick_mockups {product (id or Shopify link), shots: ["giường", "sofa"], relight?, video?}
  → one AI-drawn mockup try per shot (relight default true) and one video; trial by default.
- Studio 3D page (since 2026-12-15, menu "Studio 3D" = /studios): every studio has a short code — the user says "S7";
  find_studio {q: "S7" | name} resolves it (several name matches → ask which). Studio names are unique.
  list_studios {full: true} = the page list (shots ready/total, bases, last build, file sizes).
  Change build parameters: update_studio_params {studio_id (or S7), place?, bedstyle?, size?, fabric?, seed?,
  sun_hour? 6–19, jitter? 0–3} → rebuilds (rebuild: false to only save); then render_studio_shot each shot again.
  Edit inside the scene: list_studio_objects {studio_id} (names, location, size from the last build) →
  set_studio_edits {studio_id, edits} (move / rotate / scale / hide / material / add; whole list) → build_studio_scene.
  Edits only take effect once the render machine supports them — say so if the build log has no EDIT_OK.
  Try risky changes on duplicate_studio {studio_id, name?} first (copies config, edits, shot cameras; build it).

## Every editor button has a tool (asked 2026-11-24)
What the web page does, a tool does — through the same handler, so the same owner rules hold.
- Customer carts (Giỏ hàng khách): list_carts {from?, to?, store?} — every storefront Add to cart with its preview /
  print files; "what did customers design / leave in the cart" starts here. print_status (the server draws the file
  after Add to cart, ~1 minute; link /print/<id>.png): pending / done / failed + print_error; missing or failed → remake_cart_print {cart_id}, then read
  list_carts again after ~1 minute.
- How long customers wait for their AI picture (Thời gian vẽ ảnh): list_photo_times {from?, to?, site?, status?} — "is the
  image API slow / failing", "which API drew this"; stats has each API's usual time, rows[].draws every attempt.
- Products: clone_product (Nhân bản — a copy without mockups, SKU or Shopify link), update_product also main_asset_id
  (Đặt làm chính), thumbnail_url, notes, samples (the default picks: list_product_options default_picks, by region
  id), update_asset (rename, swatch colour, move a variant to another group) / delete_asset (ask first; a mockup →
  delete_mockup), link_library_main / unlink_library_main (a library clipart as a version), fit_artwork_to_base (an
  artwork's "Khớp canvas với khuôn base"), set_photo_zone (a customer-photo layer's place, per version),
  make_version_thumbs (the version tiles), delete_version_phoi (drop a version's AI phôi). Several products outdated
  against their artwork: sync_product_from_artwork once per product (= the list's bulk update).
- Mockups: add_product_mockups (pictures made elsewhere, by https url — nothing drawn, nothing paid),
  clear_failed_mockups (Xoá N ô lỗi), delete_mockup, update_product mockup_order / mockup_off. A product the customer
  customises: make_product_mockups makes each scene a different random pick itself (names, options, a sample person /
  pet or a drawn name in each photo zone — the options you name stay fixed; vary false = exactly yours). make_product_blank is
  for old products without a base only. A refused drawing handed to you (task kind "mockup"): get_task → retry_mockup.
- Ads group ("Chạy ads" on the product list, asked 2026-12-03): the user's hand-picked DEPLOYED products to run ads on —
  update_product ads_pick true / false (FlexiPrint only, nothing on Shopify). Only when the user names the products. list_ads_products = who is in the group.
  Caridora's ads products go to GetIt (folder POD > Caridora, name + main picture) by themselves on every change;
  sync_ads_to_getit pushes now when the user asks.
- Hearts ("♥" on each card + the "Đã thả tim" filter, asked 2026-12-04): every user hearts the products they like, any
  product, not only theirs — heart_product {product_id, on}; list_hearted_products = hearted by anyone ("Đã thả tim"), mine:true = only the user's ("Tôi thả tim"). Only when asked.
- Deploy: set_preview_box (where the design sits on the preview photo, this product only), shopify_preview_links (a
  fresh preview link of deployed products). Collections: reuse check_deploy's (suggested = fits the title; a smart one
  is joined through its rules); none fits → create_shopify_collection {title, product_id} (a title already there is
  reused). check_deploy shopify.handAdded (pictures added by hand on Shopify) → deploy_product remove_shopify_media_ids
  takes them off; customerPhoi.applies → deploy_product customer_phoi (the Deploy page's "Phôi AI có ảnh khách").
  A product with several AI photo slots (3+, e.g. a photo-collage blanket): set_multi_photo {product_id, on: true} =
  ONE popup on the store for every slot (preview left, slots right, AI jobs side by side) — live at once, no deploy;
  only when the user asks for it (it is the owner's per-product choice).
  Several photos in ONE slot ("khách up 1 ảnh hay nhiều ảnh cũng được" — a 9-expression baby grid from 1..N photos):
  set_photo_multi {product_id, layer: "Baby Photo", on: true, max?, exact?} (≤ 12; also set_artwork_layers photo "multi": true,
  "max_photos", "exact_count"; exact = the customer must send exactly max photos, else 1..max and the prompt copes; an
  OLD one-photo product is upgraded the same way — set_photo_multi on the product, published again by itself) — the dialog takes many files, the AI style gets them all (images 1..N, its refs after) and draws ONE
  picture; the order line lists every upload. Make the style's prompt work for 1 photo AND for many (update_ai_style).
  A picture that fills its whole slot (that grid, a collage): set_photo_fade {product_id, layer, on: false} — no soft
  fade where the frame crops it (default on: a pet cut at the chest melts into the art; also set_artwork_layers "fade").
  Customer AI drawings: a timeout / dropped
  connection is tried once more by itself; a drawing that still fails does not count against the customer's daily cap.
- Price tables: list_price_tables; create_price_table / update_price_table — prices ALWAYS through the user (first call
  = preview + confirm_token, save only on their yes); update_price_table changes every base using the table (one base
  only → update_base_product price_table, which copies a shared table); delete_price_table (ask first).
- AI photo styles of the library: list_ai_styles, update_ai_style (its prompt reaches customers at once).
- Design: get_product_design (the whole saved design: layers, options, settings, versions) → save_product_design
  (regions / items = whole lists, config = only the keys given; = the editor's "Lưu thiết kế"); prefer the narrower
  tools when one fits. clone_version (+ Version nhân bản: picture + layers copied as a new version, saved).
- Product base page: update_base_product also print_areas (every side), cut (khuon | alpha | none, border, hanging
  hole), preview (photo url, box = where the sheet sits, overlay), fulfillment, notes; clone_base_product (Nhân bản —
  try a change without moving products on Shopify). Import (admin, ask first): list_fulfiller_catalog {provider
  printbelle | merchize | printway} → import_base_product (merchize needs teeinblue_connection); refresh_base_from_fulfiller
  (Khuôn + phôi từ xưởng). Pictures (paid AI calls — the user's yes first): make_base_khuon_phoi (phôi trơn from the
  fulfiller's), base_scenes_auto {start: true} (the 3 ready backgrounds; without start = how it goes), make_base_scene
  {base_id, prompt | preset} → base_scene_status. Then base_preview_check / render_base_preview (a real design on a
  scene) → set_base_preview {base_id, scene_id}. set_base_assembly (Ráp mảnh may: sewn pieces, swap, off). After the
  preview / assembly changed: republish_base (no confirm = which products show an old preview on the store; confirm
  true = Cập nhật store).
- Base preview tasks (kind "base_preview"): the same tools with task_id; set_base_preview ONLY when the request says apply.
- Clipart library: create_category / update_category (only the fields given) / delete_category (empty only);
  upload_clipart (image_url or data_base64; parent_id = a set member, rendition = a vật liệu version), update_clipart
  (name, spec, tags, category — origins only), clipart_usage → delete_clipart (force only after the editor says so) or
  replace_clipart (an edited one takes its place in every product); promote_to_library (a product's picture → library).
- Fonts: list_fonts / upload_font (.ttf .otf .woff) / delete_font. AI photo styles: create_ai_style → make_ai_style_demo
  (paid: one AI picture) / update_ai_style (also remove_background, ref_urls — our urls) / delete_ai_style.
  remove_background false = the AI picture is kept whole, backdrop included (full-bleed art on a blanket); it is the
  only switch — the photo zone always asks for a cut-out and the style's tick decides.
- Khuôn in: draw_print_template_ai (not saved: look, then) → save_print_template (any shape: no template_id = new;
  spec given whole), make_template_blank_ai (phôi AI). upload_image: a picture (url or base64) → our url for every
  tool that takes one. create_blank_artwork: an empty artwork on a base or a W×H canvas.
- A signed-in user also: list_agent_tasks / open_agent_task (content, mockup, base_preview, char — what the buttons
  open) / cancel_agent_task / answer_agent_task; char_list_sets, char_rename_set, char_delete_set (confirm, ask first).
  Every change above is its maker's or an admin's; deletes are asked first.
- Bộ nhân vật by hand (its page's buttons, no task needed): char_get_set (files, 3a matte, 3c regions — the ids and
  urls) → char_edit_file (a clipart file: mask = its new alpha on the bộ's canvas, move {dx, dy}, fix = cân màu; every
  colour of the option follows) / char_revert_file (hoàn tác) / char_approve_layers; char_cut_step (matte: start, fix
  points, revert, approve; plan: start, region key + mask, revert key, approve). A bộ ảnh khách: char_order_photo_styles,
  char_set_test_photos. @flexiprint working on the bộ is told of each change, as for a change on the page.
- Lưu thành bộ clipart: char_extract_set {product_id, region_ids (get_product_design), name, version_id?} — the layers
  copied at the same place into a new bộ (its picture drawn on the server).
- Mockup library: list_mockup_packs (full = the scenes) → save_mockup_pack (no pack_id = new; slides given whole;
  pictures via upload_mockup_pack_image) / delete_mockup_pack (confirm). Thư viện ảnh mockup: list_pack_images,
  get_pack_image, upload_pack_image, delete_pack_image (confirm). mockup_sample_photos: sample people / pets for a photo
  zone through its styles (paid: one AI picture each, nothing saved). list_presets: material presets (read-only).
- Bộ nhân vật, besides the steps above: char_get_brief (the brief only, small), char_plan_pictures (your 3b plan),
  char_refine_master (an in-place edit of a master), char_use_edit (back to an earlier, better 3b attempt),
  char_make_blank (step 4 phôi trơn). Drawn pose by pose: char_draw_poses → char_compose (each version's placement) →
  char_set_behind (part of a doll behind the others); drawn version by version: char_versions. Bộ ảnh khách:
  char_save_photo_style / char_remove_photo_style / char_test_photo_styles / char_style_demo. Bộ import
  (set.brief.imported): char_import_files / char_import_read → char_import_locate / char_import_diff →
  char_import_preview → char_import_build → char_import_deploy; char_import_rethumb (option pictures again).

## The 3 kinds of bộ (kiểu 1 / 2 / 3)
People in the company name a set by its kind ("làm bộ kiểu 1…"); the library's Clipart tab filters by it and the
"Tạo bộ clipart mới" popup asks them to say it. Same rule as lib/set-kind.ts:
- KIỂU 1 — the customer picks clipart ON A CHARACTER (hair, outfit, hat, held item…): a drawn bộ nhân vật, or a
  Teeinblue import. = char_create_set kind "character", brief.photoZones empty.
- KIỂU 2 — NO clipart to pick: the zones are layers put together, or take the customer's uploaded photo (a bộ ảnh
  khách: pet memorial, portrait). = char_create_set kind "photo" (brief.photoZones[0] = the customer's photo).
- KIỂU 3 — BOTH: clipart to pick AND a zone for the customer's photo (an elf / Santa body with the customer's face).
  = char_create_set kind "character" + brief.photoZones [{treat: "face", where: "the left elf's face"}].
The request names the kind → build exactly that kind. It does not, and the pictures / words do not settle it (is
there a customer photo? does the customer pick clipart?) → ask once, briefly, which kind (1, 2 or 3), and end your turn.
Never turn one kind into another on your own (no photo zone added to a kiểu 1, no clipart choices in a kiểu 2).

## A bộ nhân vật from idea to Shopify
1 Brief (idea, product = a PRODUCT BASE: brief.product.baseId from list_base_products — its print area is the
canvas, its khuôn's safe zone the composition; style, references, subjects + slots, photo zones, texts, backdrops,
mockup scenes) → 2 Master (one picture, approved) → 3 Layer: 3a the master at print size, 3b the pictures the files
are cut from (the paper doll + every option drawn on it), 3c regions (what each option drew anew) → files ("Tạo bộ
custom" cuts them AND builds the ARTWORK: clipart folder + layers + texts + background, viewed on the base — no
khuôn, no phôi in it) → 4 backgrounds, the artwork's preview (acrylic base: make_version_phoi) → SẢN PHẨM:
make_product_from_artwork {artwork_id, base_product_id} (the same artwork can go on several bases) → mockups on the
product → Deploy the product (Shopify product + template).
Deploy by tool (asked 2026-10-29): check_deploy {product_id} (what is missing) → fill it → deploy_product (ACTIVE by
default) — never on an artwork.

## Tasks from the web app
kind "content" (deploy page: Shopify title + description) and kind "char" (a step of a v2 bộ nhân vật, or a chat
request written on its page).
You get a message with a task id. Then: get_task → work (report_progress now and then, in Vietnamese, one short
line each) → submit_result with the JSON the task's "instructions" describe, or fail_task with the reason. Always
finish with one of the two — and only when the work is COMPLETELY over. Your result's "summary" (Vietnamese) tells
the editor what you did. The page's chat also shows, in full, your last message of the turn and your proposal block
(since 2026-11-04) — so put every detail the editor asked for in the summary or in that last message, never "see below"
pointing at nothing.
A choice that is the editor's (two good directions, a taste call, missing information): ask_user with options, then
END YOUR TURN. Their answer comes back as a new message in the same session — continue the task from there.

## Someone asks you directly on agent_ide
To make a whole new product (idea / reference pictures → product + mockups) follow flexiprint://guide/whole-set.
`;

const WHOLE_SET = `# A whole bộ from one agent_ide session

Someone in the company asks you, in the agent_ide chat, for a new custom product. You do every step in THIS
session; they follow on the set's page and answer you here. Write to them in Vietnamese, short. Image prompts in
English. Read flexiprint://guide/layer-rules first.

1. Read the request and LOOK at every picture they sent (char_add_reference, then view_image). The sample picture
   decides how the piece looks — framing (full / bust behind a sign), pose, who is in the middle, what is in front,
   the decorations, where the names sit — unless their words say otherwise; only what neither says gets the
   defaults (full body, standing side by side). Missing a deciding fact (what product, real size, how many
   characters, what the customer can change, which KIỂU 1 / 2 / 3 — see flexiprint://guide/overview)? Ask once,
   briefly, and end your turn.
2. char_create_set {name, kind, idea} (kiểu 1 and 3 → kind "character", kiểu 3 also gets brief.photoZones; kiểu 2 →
   kind "photo") → PRINT the set url it returns (this server's own address, https://flexi2.next.lc/v2/<id>). Their pictures →
   char_add_reference (url, or image_base64 of a file in the session; use sample/style/…; note = what to take).
3. Product base: list_base_products → the base of the piece they want (Acrylic Ornament, Ceramic, Glass, Poseable
   Doll…) → char_update_brief {product: {baseId}}: the artwork's canvas = its print area, its khuôn decides the safe
   zone. No base fits the product → ask them (a new base is made on the Product base page with its khuôn, price table
   and phôi) — never put a khuôn or a phôi into the set.
4. Brief: get_task (its briefRules say how) → char_update_brief: subjects + slots (hair / top / pants / glasses…, mode
   color / texture / shape), lineup (the customer picks one character / how many people), choosers (boy/girl per
   grandchild, hat / no hat…) + shownWhen, slot follows (sweater and hat follow the Theme), optional (a NO choice),
   elements (decorations: front, follows, box), texts (input / choice / fixed; top / bottom / left / right / under /
   free / on), backdrops (tile for repeat patterns), charactersBox, mockups. Sum the brief up for them (Vietnamese,
   short) and ask whether an option is missing. END YOUR TURN and wait.
5. Master: char_draw_masters (2) → char_wait → view_image → refine / redraw → show them (url + numbers) and END YOUR
   TURN: they choose. Then char_approve_master with their choice.
6. After approval do all of step "auto" (get_task instructions): 3b char_run_edits → check every picture (exactly one
   part added to the doll; no background; no magenta left; thin parts bold) → 3c char_cut what "plan" → char_status
   (every check passes) → step 4 char_draw_backdrops + char_draw_elements → char_remake_product → render_artwork a few
   combinations → fix the layout (boxes) if it does not look like the reference → acrylic base: make_version_phoi →
   make_product_from_artwork {artwork_id, base_product_id} → make_product_mockups on the PRODUCT → look.
   A short progress line (with the url) at each stage. Something wrong at a stage: fix it at that stage.
7. Done: the set url + the artwork + the product made from it (editor urls) + a few mockups, and what is still worth
   a second look. submit_result on the open task. They want changes later: char_open_task (or the open task).
`;

export const CT_MCP_RESOURCES: CtMcpResource[] = [
  { uri: "flexiprint://guide/overview", name: "FlexiPrint — how the system works", description: "Records, tools, tasks. Read first.", text: () => OVERVIEW },
  { uri: "flexiprint://guide/layer-rules", name: "Layered art — pixel-registration rules", description: "MANDATORY for any design built from swappable parts (character skin / clothes / hair): one master canvas, full-canvas exports, one box per slot, hair back/front split, linked slots.", text: () => LAYER_RULES },
  { uri: "flexiprint://guide/whole-set", name: "A whole bộ from one agent_ide session", description: "Someone asks you directly (not from the web app) for a new custom product: create the set, brief, master (they approve), auto steps, product, mockups — all in one session.", text: () => WHOLE_SET },
];
