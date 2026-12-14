-- Customize Tool 047 — render job kind 'scene' (Studio 3D step 3, 2026-12-14): the render machine builds a studio's
-- scene from its config (studio_room.py --save-blend) and the light .glb for the web viewer (export_glb.py), uploads
-- both, and the studio gets blend_url + glb_url + config.blanket. Additive; run after 046. Re-runnable.

SET search_path TO flexiprint, public;

ALTER TABLE flexiprint.ct_render_jobs DROP CONSTRAINT IF EXISTS ct_render_jobs_kind_check;
ALTER TABLE flexiprint.ct_render_jobs ADD CONSTRAINT ct_render_jobs_kind_check CHECK (kind IN ('template', 'apply', 'video', 'scene'));

NOTIFY pgrst, 'reload schema';
