-- ============================================================
-- Run ONCE in the Supabase SQL editor, BEFORE `supabase db push`,
-- on a project that already has a `public.profiles` table from
-- another app.
--
-- Migration 001 does `CREATE TABLE IF NOT EXISTS profiles`, so it
-- would silently keep the foreign table (no user_id, account_id,
-- avatar_url, …) and every later migration would fail against it.
--
-- This MOVES the old table into a `legacy` schema; nothing is
-- deleted. Its indexes, constraints and policies move with it, so
-- their names no longer clash with the new table's.
-- Not placed in supabase/migrations on purpose: it must not run on
-- fresh projects.
-- ============================================================

CREATE SCHEMA IF NOT EXISTS legacy;

ALTER TABLE IF EXISTS public.profiles SET SCHEMA legacy;

-- Triggers on auth.users from the old app may still insert into
-- `profiles` on signup. Migration 001/017 replaces the one named
-- `on_auth_user_created`; review anything else this lists and drop
-- it if it belongs to the old app:
--   DROP TRIGGER <name> ON auth.users;
SELECT tgname AS trigger_name,
       p.proname AS function_name
FROM pg_trigger t
JOIN pg_proc p ON p.oid = t.tgfoid
WHERE t.tgrelid = 'auth.users'::regclass
  AND NOT t.tgisinternal;
