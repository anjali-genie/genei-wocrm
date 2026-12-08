import { NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import type { SignupMode } from '@/hooks/use-signup-mode'

/**
 * GET /api/auth/signup-mode
 *
 * Public: tells the login and sign-up pages whether to offer
 * "Create account" to someone without an invite. The real lock is the
 * database trigger from migration 062 — this only keeps the UI honest
 * so strangers aren't shown a form that will refuse them.
 *
 * `public.signup_settings` is service-role only, so it is read here
 * with the admin client. Only the mode is returned, never the domain.
 * If the table doesn't exist yet (062 not applied), sign-up is still
 * open at the database, so report 'open'.
 */
export async function GET() {
  let mode: SignupMode = 'open'
  try {
    const { data, error } = await supabaseAdmin()
      .from('signup_settings')
      .select('mode')
      .maybeSingle()
    if (!error && data?.mode) mode = data.mode as SignupMode
    // A missing row with the table present means the trigger fails
    // closed to invite-only, so match it.
    if (!error && !data) mode = 'invite'
  } catch {
    // Keep 'open': the page then behaves exactly as before.
  }
  return NextResponse.json({ mode })
}
