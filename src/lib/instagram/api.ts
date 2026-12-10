/**
 * Thin client for the Instagram API with Instagram Login
 * (graph.instagram.com). Only what the Inbox needs: who am I, subscribe
 * the account to DM webhooks, look up a customer's profile, send a DM,
 * and refresh the long-lived token.
 *
 * Docs: developers.facebook.com/documentation/instagram-platform/
 *       instagram-api-with-instagram-login/messaging-api
 */

export const IG_GRAPH_VERSION = process.env.INSTAGRAM_GRAPH_VERSION || 'v25.0'
const IG_GRAPH = `https://graph.instagram.com/${IG_GRAPH_VERSION}`

/** Meta caps DM text at 1000 bytes (UTF-8). */
export const IG_MAX_TEXT_BYTES = 1000

export class InstagramApiError extends Error {
  constructor(
    message: string,
    readonly code?: number,
    readonly status?: number,
  ) {
    super(message)
    this.name = 'InstagramApiError'
  }
}

async function igFetch<T>(
  url: string,
  token: string,
  init?: { method?: string; body?: unknown },
): Promise<T> {
  const res = await fetch(url, {
    method: init?.method ?? 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: init?.body ? JSON.stringify(init.body) : undefined,
    cache: 'no-store',
  })
  const json = (await res.json().catch(() => ({}))) as {
    error?: { message?: string; code?: number }
  } & T
  if (!res.ok || json.error) {
    throw new InstagramApiError(
      json.error?.message ?? `Instagram API error (HTTP ${res.status})`,
      json.error?.code,
      res.status,
    )
  }
  return json
}

export interface IgMe {
  /** The professional account's Instagram user id — webhook entry.id. */
  user_id: string
  username?: string
  name?: string
}

export function fetchMe(token: string): Promise<IgMe> {
  return igFetch<IgMe>(`${IG_GRAPH}/me?fields=user_id,username,name`, token)
}

/** Turn on DM webhooks for this account (idempotent at Meta). */
export async function subscribeToMessages(token: string): Promise<void> {
  await igFetch(
    `${IG_GRAPH}/me/subscribed_apps?subscribed_fields=messages`,
    token,
    { method: 'POST' },
  )
}

export interface IgProfile {
  name?: string
  username?: string
}

/** Best-effort: Meta only returns this for users who messaged the account. */
export async function fetchProfile(token: string, igsid: string): Promise<IgProfile | null> {
  try {
    return await igFetch<IgProfile>(
      `${IG_GRAPH}/${encodeURIComponent(igsid)}?fields=name,username`,
      token,
    )
  } catch {
    return null
  }
}

export type IgOutbound =
  | { kind: 'text'; text: string }
  | { kind: 'image' | 'video' | 'audio' | 'file'; url: string }

/** Sends one DM; returns Meta's message id (mid). */
export async function sendDirectMessage(
  token: string,
  recipientIgsid: string,
  msg: IgOutbound,
): Promise<string> {
  const message =
    msg.kind === 'text'
      ? { text: msg.text }
      : { attachment: { type: msg.kind, payload: { url: msg.url } } }
  const res = await igFetch<{ message_id?: string }>(`${IG_GRAPH}/me/messages`, token, {
    method: 'POST',
    body: { recipient: { id: recipientIgsid }, message },
  })
  if (!res.message_id) throw new InstagramApiError('Instagram returned no message id')
  return res.message_id
}

/** Long-lived tokens last 60 days and can be refreshed once 24h old. */
export async function refreshLongLivedToken(
  token: string,
): Promise<{ access_token: string; expires_in: number }> {
  const url =
    `https://graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token` +
    `&access_token=${encodeURIComponent(token)}`
  const res = await fetch(url, { cache: 'no-store' })
  const json = (await res.json().catch(() => ({}))) as {
    access_token?: string
    expires_in?: number
    error?: { message?: string; code?: number }
  }
  if (!res.ok || !json.access_token) {
    throw new InstagramApiError(json.error?.message ?? 'Token refresh failed', json.error?.code, res.status)
  }
  return { access_token: json.access_token, expires_in: json.expires_in ?? 0 }
}

export function utf8Bytes(text: string): number {
  return Buffer.byteLength(text, 'utf8')
}
