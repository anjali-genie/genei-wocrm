import type { SupabaseClient } from '@supabase/supabase-js'
import { decrypt, encrypt } from '@/lib/whatsapp/encryption'
import { isUnifiedToken, refreshLongLivedToken } from './api'

export interface InstagramConfigRow {
  id: string
  account_id: string
  user_id: string
  ig_user_id: string
  username: string | null
  access_token: string
  token_expires_at: string | null
  status: 'connected' | 'disconnected'
  /** Migration 067. Max 4; `answer` is sent automatically when tapped. */
  ice_breakers?: IceBreaker[] | null
}

export interface IceBreaker {
  question: string
  answer?: string | null
}

export interface LoadedInstagramConfig extends InstagramConfigRow {
  /** Decrypted token. */
  token: string
}

const DAY_MS = 24 * 60 * 60 * 1000
/** Refresh when fewer than this many days are left on the token. */
const REFRESH_WHEN_LEFT_MS = 10 * DAY_MS

export function needsTokenRefresh(expiresAt: string | null, now = Date.now()): boolean {
  if (!expiresAt) return false
  const left = new Date(expiresAt).getTime() - now
  return Number.isFinite(left) && left > 0 && left < REFRESH_WHEN_LEFT_MS
}

function withToken(row: InstagramConfigRow): LoadedInstagramConfig {
  return { ...row, token: decrypt(row.access_token) }
}

/**
 * Refreshes the 60-day token when it is close to expiry. Best-effort:
 * a failure keeps the current token (it is still valid until expiry).
 */
async function maybeRefresh(
  admin: SupabaseClient,
  cfg: LoadedInstagramConfig,
): Promise<LoadedInstagramConfig> {
  // Unified-login tokens never expire; only Instagram Login ones refresh.
  if (isUnifiedToken(cfg.token) || !needsTokenRefresh(cfg.token_expires_at)) return cfg
  try {
    const fresh = await refreshLongLivedToken(cfg.token)
    const expires = fresh.expires_in
      ? new Date(Date.now() + fresh.expires_in * 1000).toISOString()
      : null
    await admin
      .from('instagram_config')
      .update({
        access_token: encrypt(fresh.access_token),
        token_expires_at: expires,
        updated_at: new Date().toISOString(),
      })
      .eq('id', cfg.id)
    return { ...cfg, token: fresh.access_token, token_expires_at: expires }
  } catch (err) {
    console.error('[instagram] token refresh failed:', err instanceof Error ? err.message : err)
    return cfg
  }
}

export async function loadInstagramConfigForAccount(
  admin: SupabaseClient,
  accountId: string,
): Promise<LoadedInstagramConfig | null> {
  const { data } = await admin
    .from('instagram_config')
    .select('*')
    .eq('account_id', accountId)
    .eq('status', 'connected')
    .maybeSingle()
  if (!data) return null
  return maybeRefresh(admin, withToken(data as InstagramConfigRow))
}

export async function loadInstagramConfigByIgUserId(
  admin: SupabaseClient,
  igUserId: string,
): Promise<LoadedInstagramConfig | null> {
  const { data } = await admin
    .from('instagram_config')
    .select('*')
    .eq('ig_user_id', igUserId)
    .eq('status', 'connected')
    .maybeSingle()
  if (!data) return null
  return maybeRefresh(admin, withToken(data as InstagramConfigRow))
}
