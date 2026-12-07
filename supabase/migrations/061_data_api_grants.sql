-- ============================================================
-- 061 — Data API table grants
--
-- Older Supabase projects granted every new table in `public` to
-- anon / authenticated / service_role automatically, and migrations
-- 001–060 were written against that. Newer projects no longer do,
-- so on a fresh project every PostgREST read fails with a
-- permission error before RLS is even consulted — the first symptom
-- is `[AuthProvider] fetchProfile error` on login.
--
-- This restores the standard Supabase grants. Access control stays
-- with RLS, which is enabled on every table in `public`.
-- Idempotent: GRANT on an existing privilege is a no-op.
-- ============================================================

GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;

GRANT ALL ON ALL TABLES    IN SCHEMA public TO anon, authenticated, service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO anon, authenticated, service_role;

-- Re-apply the deliberate narrowings the blanket grant above undoes.
-- 027: clients may only flip notifications.read_at, nothing else.
REVOKE UPDATE ON notifications FROM authenticated;
GRANT UPDATE (read_at) ON notifications TO authenticated;
-- 054: webhook status buffer is service-role only.
REVOKE ALL ON TABLE pending_message_statuses FROM anon, authenticated;

-- Tables and sequences created by later migrations get the same grants.
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT ALL ON TABLES    TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;
