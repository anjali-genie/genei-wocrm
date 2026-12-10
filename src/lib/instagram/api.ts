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
/** Overridable only for local testing against a mock server. */
const IG_HOST = (process.env.INSTAGRAM_GRAPH_BASE || 'https://graph.instagram.com').replace(/\/$/, '')
const IG_GRAPH = `${IG_HOST}/${IG_GRAPH_VERSION}`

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
export async function subscribeToMessages(token: string): Promise<void> {
  await igFetch(
    `${IG_GRAPH}/me/subscribed_apps?subscribed_fields=${IG_SUBSCRIBED_FIELDS.join(',')}`,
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
  token: string,
  recipient: IgRecipient,
  msg: IgOutbound,
): Promise<string> {
  const res = await igFetch<{ message_id?: string }>(`${IG_GRAPH}/me/messages`, token, {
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
  token: string,
  commentId: string,
  text: string,
): Promise<string | null> {
  const res = await igFetch<{ id?: string }>(
    `${IG_GRAPH}/${encodeURIComponent(commentId)}/replies`,
    token,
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
export async function listRecentMedia(token: string, limit = 25): Promise<IgMedia[]> {
  const res = await igFetch<{ data?: IgMedia[] }>(
    `${IG_GRAPH}/me/media?fields=id,caption,media_type,media_product_type,thumbnail_url,media_url,permalink,timestamp&limit=${limit}`,
    token,
  )
  return res.data ?? []
}

/** Meta allows at most 4 ice breakers, 80 characters each. */
export const IG_MAX_ICE_BREAKERS = 4

/** Sets (or, with an empty list, removes) the DM ice-breaker questions. */
export async function setIceBreakers(
  token: string,
  questions: Array<{ question: string; payload: string }>,
): Promise<void> {
  if (questions.length === 0) {
    await igFetch(`${IG_GRAPH}/me/messenger_profile`, token, {
      method: 'DELETE',
      body: { fields: ['ice_breakers'], platform: 'instagram' },
    })
    return
  }
  await igFetch(`${IG_GRAPH}/me/messenger_profile`, token, {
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
