-- ============================================================
-- 063 — Webhook event store ("save first")
--
-- Until now the WhatsApp webhook verified Meta's signature, answered
-- 200 and only then processed the payload inside `after()`. If the
-- process died in between (deploy, restart, crash, OOM) the event was
-- gone: Meta had its 200 and never resends it.
--
-- Now every signed payload is written here BEFORE the 200 goes back.
-- If that write fails the webhook answers 500, so Meta retries the
-- delivery instead of it being silently lost. Processing then marks
-- the row processed or failed, so stuck and failed events are visible
-- and can be replayed (a later step adds the automatic replay worker).
--
-- `payload_sha256` is the hash of the exact signed bytes. Meta resends
-- the identical body when it didn't get our 200, so the unique index
-- turns those retries into a lookup instead of a second copy.
--
-- Service-role only: the webhook writes with the service-role client.
-- Idempotent.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.webhook_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider TEXT NOT NULL DEFAULT 'whatsapp',
  payload JSONB NOT NULL,
  payload_sha256 TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'received'
    CHECK (status IN ('received', 'processing', 'processed', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  processed_at TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS webhook_events_provider_sha256_key
  ON public.webhook_events (provider, payload_sha256);

-- What a replay worker scans: anything not finished, oldest first.
CREATE INDEX IF NOT EXISTS webhook_events_unfinished_idx
  ON public.webhook_events (received_at)
  WHERE status IN ('received', 'processing', 'failed');

ALTER TABLE public.webhook_events ENABLE ROW LEVEL SECURITY;
-- Migration 061's default privileges grant new public tables to
-- anon/authenticated; this table is never read from the browser.
REVOKE ALL ON TABLE public.webhook_events FROM anon, authenticated;
