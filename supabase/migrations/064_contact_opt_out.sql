-- ============================================================
-- 064 — Contact opt-out ("STOP")
--
-- First piece of the policy gate: a customer who replies STOP must not
-- be messaged again — not by an agent, a broadcast, an automation, a
-- flow or the AI assistant — until they reply START.
--
--   opted_out_at      when they opted out; NULL = may be messaged
--   opted_out_source  how: 'keyword' (they sent STOP) or 'manual'
--                     (an agent marked them in the CRM)
--
-- Every outbound path checks opted_out_at before calling Meta
-- (src/lib/policy/opt-out.ts). Existing contacts default to NULL, so
-- nothing changes for anyone who hasn't opted out.
-- Idempotent.
-- ============================================================

ALTER TABLE public.contacts
  ADD COLUMN IF NOT EXISTS opted_out_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS opted_out_source TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'contacts_opted_out_source_check'
  ) THEN
    ALTER TABLE public.contacts
      ADD CONSTRAINT contacts_opted_out_source_check
      CHECK (opted_out_source IS NULL OR opted_out_source IN ('keyword', 'manual'));
  END IF;
END $$;

-- Broadcast audiences filter opted-out contacts out per account.
CREATE INDEX IF NOT EXISTS idx_contacts_account_opted_out
  ON public.contacts (account_id)
  WHERE opted_out_at IS NOT NULL;
