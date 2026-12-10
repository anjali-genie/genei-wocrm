/**
 * Two Instagram quirks the WhatsApp code never had to deal with:
 *
 * 1. Echo duplicates. Instagram sends us a copy ("echo") of every message
 *    the business sends. With Unified-login tokens the id Meta returns for
 *    our send is NOT the echo's mid, so the (conversation_id, message_id)
 *    upsert cannot pair them and the Inbox showed every bot message twice.
 *    We pair them by text within a short window instead.
 *
 * 2. Quick replies only show in the Instagram mobile app — not on
 *    instagram.com or Instagram Lite. So bot menus also list their choices
 *    as numbers, and a typed "1" or "buy property" counts as the tap.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { stripWhatsAppFormatting } from './api'

/** How long an echo and the CRM's own send are treated as the same message. */
export const ECHO_WINDOW_MS = 2 * 60 * 1000

/** Lowercase, no formatting markers, single spaces. */
export function normalizeText(text: string | null | undefined): string {
  return stripWhatsAppFormatting(text ?? '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Same message? The echo of a menu carries header + body + choices +
 * footer, while the Inbox row keeps only the body, so one containing the
 * other counts as a match.
 */
export function sameMessageText(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = normalizeText(a)
  const y = normalizeText(b)
  if (!x || !y) return false
  return x === y || x.includes(y) || y.includes(x)
}

interface RecentRow {
  id: string
  sender_type: string
  sender_id: string | null
  content_text: string | null
  message_id: string | null
  created_at: string
}

async function recentBusinessRows(
  db: SupabaseClient,
  conversationId: string,
  now: number,
): Promise<RecentRow[]> {
  const { data } = await db
    .from('messages')
    .select('id, sender_type, sender_id, content_text, message_id, created_at')
    .eq('conversation_id', conversationId)
    .in('sender_type', ['agent', 'bot'])
    .gte('created_at', new Date(now - ECHO_WINDOW_MS).toISOString())
    .order('created_at', { ascending: false })
    .limit(10)
  return (data ?? []) as RecentRow[]
}

/**
 * An echo arrived: did the CRM itself just send (and save) this message?
 * Then the echo is a duplicate and must not be stored.
 */
export async function echoAlreadySaved(
  db: SupabaseClient,
  conversationId: string,
  echo: { mid: string; text: string | null },
  now = Date.now(),
): Promise<boolean> {
  const rows = await recentBusinessRows(db, conversationId, now)
  return rows.some(
    (r) =>
      r.message_id !== echo.mid &&
      // Rows the CRM saved itself: bot messages, or agent sends (sender_id set).
      (r.sender_type === 'bot' || r.sender_id !== null) &&
      sameMessageText(r.content_text, echo.text),
  )
}

/**
 * The CRM just sent a message: did its echo land first? Returns that echo
 * row's id so the caller updates it instead of inserting a second row.
 */
export async function findEchoRowToAdopt(
  db: SupabaseClient,
  conversationId: string,
  sent: { mid: string; text: string | null },
  now = Date.now(),
): Promise<string | null> {
  const rows = await recentBusinessRows(db, conversationId, now)
  const echo = rows.find(
    (r) =>
      r.sender_type === 'agent' &&
      r.sender_id === null &&
      r.message_id !== sent.mid &&
      sameMessageText(r.content_text, sent.text),
  )
  return echo?.id ?? null
}

// ---------------------------------------------------------------
// Typed answers to bot menus
// ---------------------------------------------------------------

export interface MenuChoice {
  id: string
  title: string
}

/** "1. 🏡 Buy property" lines + a hint, appended to a menu's text. */
export function numberedChoicesText(choices: Array<{ title: string }>): string {
  if (choices.length === 0) return ''
  const lines = choices.map((c, i) => `${i + 1}. ${c.title}`).join('\n')
  return `${lines}\n\n(Tap a button or reply with the number)`
}

/** Letters and digits only, lowercase — "🏡 Buy property!" → "buy property". */
function looseKey(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

/** Which choice a typed reply means: its number, its title, or its id. */
export function matchTypedChoice(text: string, choices: MenuChoice[]): string | null {
  const raw = text.trim()
  if (!raw || choices.length === 0) return null
  const num = raw.match(/^(\d{1,2})[.)]?$/)
  if (num) {
    const idx = Number(num[1]) - 1
    return choices[idx]?.id ?? null
  }
  const key = looseKey(raw)
  if (!key) return null
  const hit =
    choices.find((c) => looseKey(c.title) === key) ??
    choices.find((c) => looseKey(c.id) === key)
  return hit?.id ?? null
}

/** Choices of a stored bot menu (`messages.interactive_payload`). */
export function choicesFromPayload(payload: unknown): MenuChoice[] {
  if (!payload || typeof payload !== 'object') return []
  const p = payload as {
    buttons?: Array<{ id?: string; title?: string }>
    sections?: Array<{ rows?: Array<{ id?: string; title?: string }> }>
  }
  const raw = p.buttons ?? p.sections?.flatMap((s) => s.rows ?? []) ?? []
  return raw
    .filter((c): c is { id: string; title: string } => Boolean(c?.id && c?.title))
    .map((c) => ({ id: c.id, title: c.title }))
}

/**
 * The customer typed instead of tapping: if the business's last message
 * was a menu, map the text to that menu's choice id.
 */
export async function typedReplyToChoice(
  db: SupabaseClient,
  conversationId: string,
  text: string,
): Promise<string | null> {
  if (!text.trim()) return null
  const { data } = await db
    .from('messages')
    .select('content_type, interactive_payload')
    .eq('conversation_id', conversationId)
    .eq('sender_type', 'bot')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  const row = data as { content_type?: string; interactive_payload?: unknown } | null
  if (!row || row.content_type !== 'interactive') return null
  return matchTypedChoice(text, choicesFromPayload(row.interactive_payload))
}
