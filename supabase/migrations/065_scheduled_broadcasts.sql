-- ============================================================
-- 065 — Scheduled broadcasts
--
-- `broadcasts.scheduled_at` and the 'scheduled' status have existed
-- since 001 but nothing used them. The wizard now saves a broadcast
-- (with all its recipient rows) as 'scheduled', and the server-side
-- scheduler (GET /api/broadcasts/cron) sends it once scheduled_at has
-- passed.
--
--   header_media_url  the image/video/document chosen for a media-header
--                     template. A "send now" broadcast passes it straight
--                     to Meta from the browser; a scheduled one is sent
--                     later by the server, so it has to be stored.
--
-- Idempotent.
-- ============================================================

ALTER TABLE public.broadcasts
  ADD COLUMN IF NOT EXISTS header_media_url TEXT;

-- The scheduler's only query: due broadcasts, oldest first.
CREATE INDEX IF NOT EXISTS idx_broadcasts_scheduled_due
  ON public.broadcasts (scheduled_at)
  WHERE status = 'scheduled';
