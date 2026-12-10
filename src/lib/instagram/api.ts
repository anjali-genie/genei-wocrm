/**
 * Thin client for Instagram messaging. Two kinds of token work:
 *
 *  - Instagram Login (token starts "IG…"): graph.instagram.com, calls go
 *    to `/me/...`, the token lasts 60 days and is refreshed.
 *  - Unified login (token starts "EAA…", the only option Meta offers new
 *    apps since late 2026): a Business Integration System User token on
 *    graph.facebook.com, calls go to `/{ig-user-id}/...`, no Facebook Page
 *    needed, and the token does not expire.
 *
 * Docs: developers.facebook.com/documentation/instagram-platform/
 *       instagram-api-with-instagram-login/messaging-api
 */

export const IG_GRAPH_VERSION = process.env.INSTAGRAM_GRAPH_VERSION || 'v25.0'
/** Overridable only for local testing against a mock server. */
const IG_HOST = (process.env.INSTAGRAM_GRAPH_BASE || 'https://graph.instagram.com').replace(/\/$/, '')
const IG_GRAPH = `${IG_HOST}/${IG_GRAPH_VERSION}`
const FB_HOST = (process.env.INSTAGRAM_GRAPH_BASE || 'https://graph.facebook.com').replace(/\/$/, '')
const FB_GRAPH = `${FB_HOST}/${IG_GRAPH_VERSION}`

/** Unified-login (Facebook) tokens start with "EAA"; Instagram Login ones with "IG". */
export function isUnifiedToken(token: string): boolean {
  return token.startsWith('EAA')
}

/**
 * Credentials for a call: a bare token (Instagram Login only), or the
 * stored config, whose `ig_user_id` Unified-login calls need in the path.
 */
export type IgAuth = string | { token: string; ig_user_id?: string | null }

/** Where to send a call for this token, and what stands in for "me". */
export function igEndpoint(auth: IgAuth): { base: string; self: string; token: string } {
  const token = typeof auth === 'string' ? auth : auth.token
  if (!isUnifiedToken(token)) return { base: IG_GRAPH, self: 'me', token }
  const igUserId = typeof auth === 'string' ? null : auth.ig_user_id
  if (!igUserId) throw new InstagramApiError('Instagram account id missing for this token')
  return { base: FB_GRAPH, self: encodeURIComponent(igUserId), token }
}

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

/**
 * Unified login: the Instagram accounts the business shared with the app
 * when the token was generated. Returns them as `IgMe` (first one is used).
 */
export async function fetchUnifiedAccounts(token: string): Promise<IgMe[]> {
  const res = await igFetch<{ data?: Array<{ id: string; username?: string; name?: string }> }>(
    `${FB_GRAPH}/me/assigned_instagram_accounts?fields=id,username,name`,
    token,
  )
  return (res.data ?? []).map((a) => ({ user_id: String(a.id), username: a.username, name: a.name }))
}

/** Who this token belongs to, for either kind of token. */
export async function identifyAccount(token: string): Promise<IgMe> {
  if (!isUnifiedToken(token)) return fetchMe(token)
  const accounts = await fetchUnifiedAccounts(token)
  if (accounts.length === 0) {
    throw new InstagramApiError(
      'No Instagram account was shared with the app. Generate the token again and pick your Instagram account.',
    )
  }
  return accounts[0]
}

/**
 * Webhook fields this CRM handles: DMs, comments (comment → DM),
 * ice-breaker taps (postbacks) and ad referrals.
 */
export const IG_SUBSCRIBED_FIELDS = [
  'messages',
  'comments',
  'messaging_postbacks',
  'messaging_referral',
] as const

/** Turn on webhooks for this account (idempotent at Meta). */
export async function subscribeToMessages(auth: IgAuth): Promise<void> {
  const ep = igEndpoint(auth)
  await igFetch(
    `${ep.base}/${ep.self}/subscribed_apps?subscribed_fields=${IG_SUBSCRIBED_FIELDS.join(',')}`,
    ep.token,
    { method: 'POST' },
  )
}

export interface IgProfile {
  name?: string
  username?: string
}

/** Best-effort: Meta only returns this for users who messaged the account. */
export async function fetchProfile(auth: IgAuth, igsid: string): Promise<IgProfile | null> {
  try {
    const ep = igEndpoint(auth)
    return await igFetch<IgProfile>(
      `${ep.base}/${encodeURIComponent(igsid)}?fields=name,username`,
      ep.token,
    )
  } catch {
    return null
  }
}

/** Meta caps: 13 quick replies, 20 characters per title. */
export const IG_MAX_QUICK_REPLIES = 13
export const IG_QUICK_REPLY_TITLE_MAX = 20

export type IgOutbound =
  | { kind: 'text'; text: string }
  | { kind: 'image' | 'video' | 'audio' | 'file'; url: string }
  | {
      kind: 'quick_replies'
      text: string
      options: Array<{ title: string; payload: string }>
    }

/** Who receives the DM: a user (IGSID), or the author of a comment (private reply). */
export type IgRecipient = string | { comment_id: string }

/**
 * Instagram shows WhatsApp markup literally, so `*bold*`, `_italic_`,
 * `~strike~` and ```mono``` lose their markers. Only markers that wrap a
 * word are removed, so snake_case, a*b or emails stay untouched.
 */
export function stripWhatsAppFormatting(text: string): string {
  return text
    .replace(/```([\s\S]+?)```/g, '$1')
    .replace(/(^|[^\w*])\*(?=\S)([^\n*]*?\S)\*(?![\w*])/g, '$1$2')
    .replace(/(^|[^\w_])_(?=\S)([^\n_]*?\S)_(?![\w_])/g, '$1$2')
    .replace(/(^|[^\w~])~(?=\S)([^\n~]*?\S)~(?![\w~])/g, '$1$2')
}

export function toIgMessageBody(msg: IgOutbound): Record<string, unknown> {
  if (msg.kind === 'text') return { text: stripWhatsAppFormatting(msg.text) }
  if (msg.kind === 'quick_replies') {
    return {
      text: stripWhatsAppFormatting(msg.text),
      quick_replies: msg.options.slice(0, IG_MAX_QUICK_REPLIES).map((o) => ({
        content_type: 'text',
        title: o.title.slice(0, IG_QUICK_REPLY_TITLE_MAX),
        payload: o.payload,
      })),
    }
  }
  return { attachment: { type: msg.kind, payload: { url: msg.url } } }
}

/** Sends one DM; returns Meta's message id (mid). */
export async function sendDirectMessage(
  auth: IgAuth,
  recipient: IgRecipient,
  msg: IgOutbound,
): Promise<string> {
  const ep = igEndpoint(auth)
  const res = await igFetch<{ message_id?: string }>(`${ep.base}/${ep.self}/messages`, ep.token, {
    method: 'POST',
    body: {
      recipient: typeof recipient === 'string' ? { id: recipient } : recipient,
      message: toIgMessageBody(msg),
    },
  })
  if (!res.message_id) throw new InstagramApiError('Instagram returned no message id')
  return res.message_id
}

/** Public reply under a comment. Returns the new comment id. */
export async function replyToComment(
  auth: IgAuth,
  commentId: string,
  text: string,
): Promise<string | null> {
  const ep = igEndpoint(auth)
  const res = await igFetch<{ id?: string }>(
    `${ep.base}/${encodeURIComponent(commentId)}/replies`,
    ep.token,
    { method: 'POST', body: { message: stripWhatsAppFormatting(text) } },
  )
  return res.id ?? null
}

export interface IgMedia {
  id: string
  caption?: string
  media_type?: string
  media_product_type?: string
  thumbnail_url?: string
  media_url?: string
  permalink?: string
  timestamp?: string
}

/** The account's latest posts / reels, for picking one in a comment rule. */
export async function listRecentMedia(auth: IgAuth, limit = 25): Promise<IgMedia[]> {
  const ep = igEndpoint(auth)
  const res = await igFetch<{ data?: IgMedia[] }>(
    `${ep.base}/${ep.self}/media?fields=id,caption,media_type,media_product_type,thumbnail_url,media_url,permalink,timestamp&limit=${limit}`,
    ep.token,
  )
  return res.data ?? []
}

/** Meta allows at most 4 ice breakers, 80 characters each. */
export const IG_MAX_ICE_BREAKERS = 4

/** Sets (or, with an empty list, removes) the DM ice-breaker questions. */
export async function setIceBreakers(
  auth: IgAuth,
  questions: Array<{ question: string; payload: string }>,
): Promise<void> {
  const ep = igEndpoint(auth)
  const url = `${ep.base}/${ep.self}/messenger_profile`
  if (questions.length === 0) {
    await igFetch(url, ep.token, {
      method: 'DELETE',
      body: { fields: ['ice_breakers'], platform: 'instagram' },
    })
    return
  }
  await igFetch(url, ep.token, {
    method: 'POST',
    body: {
      platform: 'instagram',
      ice_breakers: [
        {
          locale: 'default',
          call_to_actions: questions
            .slice(0, IG_MAX_ICE_BREAKERS)
            .map((q) => ({ question: q.question.slice(0, 80), payload: q.payload })),
        },
      ],
    },
  })
}

/** Long-lived tokens last 60 days and can be refreshed once 24h old. */
export async function refreshLongLivedToken(
  token: string,
): Promise<{ access_token: string; expires_in: number }> {
  const url =
    `${IG_HOST}/refresh_access_token?grant_type=ig_refresh_token` +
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
