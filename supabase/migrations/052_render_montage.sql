-- 052: render job kind «montage» — several Studio 3D camera moves (any studios) filmed and joined with soft
-- cross-fades into one mp4 on the render machine (asked 2026-12-16; server/studio-videos.ts makeStudioVideo,
-- MCP make_studio_video). Agent part files (subject.blend / scene.blend) live in ct_studio_versions.meta.parts.
ALTER TABLE flexiprint.ct_render_jobs DROP CONSTRAINT IF EXISTS ct_render_jobs_kind_check;
ALTER TABLE flexiprint.ct_render_jobs ADD CONSTRAINT ct_render_jobs_kind_check
  CHECK (kind IN ('template', 'apply', 'video', 'montage', 'scene', 'import', 'design_studio'));
