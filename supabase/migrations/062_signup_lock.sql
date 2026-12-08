-- ============================================================
-- 062 — Sign-up lock
--
-- Until now anyone who found the deployment could create an account
-- (`supabase.auth.signUp` is callable straight from the browser with
-- the public anon key), so hiding the /signup page alone would not
-- stop them. This enforces who may sign up inside the database, on
-- the INSERT into auth.users itself, where no client can go around it.
--
-- One setting, `public.signup_settings.mode`:
--
--   'invite' (default) — only people holding a valid, unexpired,
--                        unused team invite link may sign up.
--   'domain'           — invite holders, plus anyone whose email is
--                        on `allowed_domain` (e.g. 'genierealty.co').
--   'open'             — anyone may sign up (the old behaviour).
--
-- Change it later from the Supabase SQL editor, no deploy needed:
--   UPDATE public.signup_settings SET mode = 'open';
--   UPDATE public.signup_settings SET mode = 'domain', allowed_domain = 'genierealty.co';
--   UPDATE public.signup_settings SET mode = 'invite';
--
-- How invite holders get through: the sign-up page passes the invite
-- token in the user metadata (`invite_token`). The trigger hashes it
-- exactly like src/lib/auth/invitations.ts (SHA-256, hex) and looks it
-- up in account_invitations. The token is then stripped from the
-- metadata so it is not left on the user record.
--
-- Existing users are unaffected: the trigger runs on INSERT only.
-- The very first user of a brand-new project is always allowed, so a
-- fresh install can still create its owner account.
-- Idempotent.
-- ============================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

CREATE TABLE IF NOT EXISTS public.signup_settings (
  -- Single-row table: the primary key can only ever be TRUE.
  id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
  mode TEXT NOT NULL DEFAULT 'invite'
    CHECK (mode IN ('invite', 'domain', 'open')),
  allowed_domain TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO public.signup_settings (id, mode)
VALUES (TRUE, 'invite')
ON CONFLICT (id) DO NOTHING;

-- Server-side only. Migration 061 sets default privileges that grant
-- every new public table to anon/authenticated, so take them back
-- explicitly; RLS with no policies is the second lock.
ALTER TABLE public.signup_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.signup_settings FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.enforce_signup_policy()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_mode TEXT;
  v_domain TEXT;
  v_token TEXT;
BEGIN
  -- Bootstrap: a brand-new project must be able to create its owner.
  IF NOT EXISTS (SELECT 1 FROM auth.users) THEN
    RETURN NEW;
  END IF;

  SELECT mode, allowed_domain INTO v_mode, v_domain
  FROM public.signup_settings
  WHERE id;

  -- Fail closed: a missing settings row means invite-only.
  v_mode := COALESCE(v_mode, 'invite');

  IF v_mode = 'open' THEN
    RETURN NEW;
  END IF;

  IF v_mode = 'domain'
     AND v_domain IS NOT NULL
     AND lower(split_part(COALESCE(NEW.email, ''), '@', 2)) = lower(trim(v_domain)) THEN
    RETURN NEW;
  END IF;

  v_token := NULLIF(NEW.raw_user_meta_data ->> 'invite_token', '');
  IF v_token IS NOT NULL AND EXISTS (
    SELECT 1
    FROM public.account_invitations
    WHERE token_hash = encode(extensions.digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex')
      AND accepted_at IS NULL
      AND expires_at > NOW()
  ) THEN
    NEW.raw_user_meta_data := NEW.raw_user_meta_data - 'invite_token';
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'signups_closed: sign-up is invite-only'
    USING ERRCODE = 'insufficient_privilege';
END;
$$;

ALTER FUNCTION public.enforce_signup_policy() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.enforce_signup_policy() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS enforce_signup_policy ON auth.users;
CREATE TRIGGER enforce_signup_policy
  BEFORE INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.enforce_signup_policy();
