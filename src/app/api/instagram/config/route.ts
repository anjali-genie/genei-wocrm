import { NextResponse } from 'next/server'
import {
  ForbiddenError,
  UnauthorizedError,
  getCurrentAccount,
  requireRole,
  toErrorResponse,
} from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/flows/admin-client'
import { encrypt } from '@/lib/whatsapp/encryption'
import { identifyAccount, isUnifiedToken, subscribeToMessages } from '@/lib/instagram/api'

/**
 * Settings → Instagram.
 *   GET    → connection status (any member)
 *   POST   → { access_token } — check it with Instagram, subscribe the
 *            account to DM webhooks, save it encrypted (admin)
 *   DELETE → disconnect (admin)
 *
 * instagram_config has RLS with no policies (migration 066), so every
 * read/write goes through the service-role client after the role check.
 */

/** Long-lived tokens from the Meta dashboard last 60 days. */
const TOKEN_LIFETIME_MS = 60 * 24 * 60 * 60 * 1000

function authError(error: unknown) {
  if (error instanceof UnauthorizedError || error instanceof ForbiddenError) {
    return toErrorResponse(error)
  }
  return null
}

export async function GET() {
  try {
    const { accountId } = await getCurrentAccount()
    const { data, error } = await supabaseAdmin()
      .from('instagram_config')
      .select('ig_user_id, username, status, connected_at, token_expires_at, ice_breakers')
      .eq('account_id', accountId)
      .maybeSingle()
    if (error && error.code !== 'PGRST205' && error.code !== '42P01') {
      return NextResponse.json({ error: error.message }, { status: 500 })
    }
    return NextResponse.json({
      connected: data?.status === 'connected',
      config: data ?? null,
      // Whether the server env is ready for Meta's webhook handshake.
      webhook_ready: Boolean(process.env.INSTAGRAM_WEBHOOK_VERIFY_TOKEN),
      migration_missing: error?.code === 'PGRST205' || error?.code === '42P01',
    })
  } catch (error) {
    const res = authError(error)
    if (res) return res
    console.error('[instagram-config] GET failed:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

export async function POST(request: Request) {
  try {
    const { accountId, userId } = await requireRole('admin')
    const body = (await request.json().catch(() => ({}))) as { access_token?: string }
    const token = body.access_token?.trim()
    if (!token) {
      return NextResponse.json({ error: 'Paste the Instagram access token first.' }, { status: 400 })
    }

    let me
    try {
      me = await identifyAccount(token)
    } catch (err) {
      return NextResponse.json(
        {
          error:
            'Instagram did not accept this token. Generate a new one in the Meta dashboard ' +
            '(your app → Instagram → API setup → Generate token) and copy all of it. ' +
            `Instagram said: ${err instanceof Error ? err.message : String(err)}`,
        },
        { status: 400 },
      )
    }
    if (!me.user_id) {
      return NextResponse.json({ error: 'Instagram returned no account id for this token.' }, { status: 400 })
    }

    // Turn on DM webhooks for this account. Not fatal: the token is still
    // good, and the user can fix app-level webhook setup afterwards.
    let subscribeError: string | null = null
    try {
      await subscribeToMessages({ token, ig_user_id: String(me.user_id) })
    } catch (err) {
      subscribeError = err instanceof Error ? err.message : String(err)
    }

    const now = new Date()
    const { error } = await supabaseAdmin()
      .from('instagram_config')
      .upsert(
        {
          account_id: accountId,
          user_id: userId,
          ig_user_id: String(me.user_id),
          username: me.username ?? null,
          access_token: encrypt(token),
          // Unified-login tokens don't expire; Instagram Login ones last 60 days.
          token_expires_at: isUnifiedToken(token)
            ? null
            : new Date(now.getTime() + TOKEN_LIFETIME_MS).toISOString(),
          status: 'connected',
          connected_at: now.toISOString(),
          updated_at: now.toISOString(),
        },
        { onConflict: 'account_id' },
      )
    if (error) {
      const taken = error.code === '23505'
      return NextResponse.json(
        {
          error: taken
            ? 'This Instagram account is already connected to another CRM account.'
            : `Could not save: ${error.message}`,
        },
        { status: taken ? 409 : 500 },
      )
    }

    return NextResponse.json({
      connected: true,
      username: me.username ?? null,
      ig_user_id: String(me.user_id),
      subscribe_error: subscribeError,
    })
  } catch (error) {
    const res = authError(error)
    if (res) return res
    console.error('[instagram-config] POST failed:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

export async function DELETE() {
  try {
    const { accountId } = await requireRole('admin')
    const { error } = await supabaseAdmin()
      .from('instagram_config')
      .delete()
      .eq('account_id', accountId)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ success: true })
  } catch (error) {
    const res = authError(error)
    if (res) return res
    console.error('[instagram-config] DELETE failed:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
