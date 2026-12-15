-- =====================================================
-- Customize Tool 048 — Studio 3D: a shot's own GPT relight prompt (asked 2026-12-15: "prompt gen hình có cần chỉnh
-- sửa gì để đẹp hơn" — prompt levels: system default → the shot's (saved here, every product uses it) → a one-off
-- prompt for one try, kept on the job). NULL = the system default (server/studio-mockups.ts RELIGHT_PROMPT).
-- Additive; run after 047. Re-runnable.
-- =====================================================

SET search_path TO flexiprint, public;

ALTER TABLE flexiprint.ct_studio_shots ADD COLUMN IF NOT EXISTS relight_prompt TEXT CHECK (relight_prompt IS NULL OR char_length(relight_prompt) BETWEEN 1 AND 4000);

NOTIFY pgrst, 'reload schema';
