import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * Opt-out policy (migration 064) — the first check of the policy gate.
 *
 * Works the way WATI and similar platforms do:
 *
 *  - A customer who replies STOP gets one confirmation message and is
 *    opted out. Replying START opts them back in (also confirmed).
 *  - Broadcasts NEVER go to an opted-out contact.
 *  - Everything else (agent replies, templates, automations, flows, AI)
 *    is blocked too — UNLESS the customer has written to us again after
 *    their STOP and that message is under 24 hours old. A customer who
 *    starts a conversation wants an answer; STOP means "no promotions",
 *    not "ignore me".
 */

// Matched against the WHOLE message (after trimming, lower-casing and
// dropping trailing punctuation), never a substring — "please don't
// stop" must not unsubscribe anyone.
const STOP_KEYWORDS = new Set([
  'stop',
  'stop all',
  'stopall',
  'unsubscribe',
  'opt out',
  'optout',
  'opt-out',
])
const START_KEYWORDS = new Set(['start', 'unstop', 'subscribe', 'opt in', 'optin', 'opt-in'])

export type OptOutKeyword = 'stop' | 'start'

export function classifyOptOutKeyword(text: string | null | undefined): OptOutKeyword | null {
  if (!text) return null
  const normalized = text
    .trim()
    .toLowerCase()
    .replace(/[\s.!?]+$/u, '')
    .replace(/\s+/gu, ' ')
  if (STOP_KEYWORDS.has(normalized)) return 'stop'
  if (START_KEYWORDS.has(normalized)) return 'start'
  return null
}

export const OPT_OUT_CONFIRMATION_TEXT =
  "You've been unsubscribed and won't receive promotional messages from us. Reply START anytime to subscribe again."
export const OPT_IN_CONFIRMATION_TEXT =
  "You're subscribed again and will receive updates from us. Reply STOP anytime to unsubscribe."

const WINDOW_MS = 24 * 60 * 60 * 1000

/**
 * Pure rule: may we message an opted-out contact right now? Only when
 * their latest inbound message came AFTER the opt-out and is still
 * inside WhatsApp's 24-hour customer-service window.
 */
export function optOutAllowsSend(
  optedOutAt: string | null | undefined,
  lastInboundAt: string | null | undefined,
  now: number = Date.now(),
): boolean {
  if (!optedOutAt) return true
  if (!lastInboundAt) return false
  const inbound = new Date(lastInboundAt).getTime()
  const optedOut = new Date(optedOutAt).getTime()
  if (Number.isNaN(inbound) || Number.isNaN(optedOut)) return false
  return inbound > optedOut && now - inbound < WINDOW_MS
}

export class ContactOptedOutError extends Error {
  readonly code = 'contact_opted_out'
  constructor() {
    super(
      'This contact replied STOP. You can message them again only after they write to you (within 24 hours) or reply START.',
    )
    this.name = 'ContactOptedOutError'
  }
}

type DbError = { code?: string; message?: string } | null

// The column doesn't exist until migration 064 runs. Treat that as
// "nobody has opted out" so shipping the code first changes nothing.
function isMissingColumn(error: DbError): boolean {
  // 42703: Postgres undefined_column. PGRST204: PostgREST unknown column.
  return error?.code === '42703' || error?.code === 'PGRST204'
}

/** True when the contact has opted out. Unknown contact → false. */
export async function isContactOptedOut(
  db: SupabaseClient,
  accountId: string,
  contactId: string,
): Promise<boolean> {
  const { data, error } = await db
    .from('contacts')
    .select('opted_out_at')
    .eq('id', contactId)
    .eq('account_id', accountId)
    .maybeSingle()
  if (error) {
    if (isMissingColumn(error)) return false
    // Fail closed: if we can't tell, don't message them.
    throw new Error(`opt-out check failed: ${error.message ?? 'unknown error'}`)
  }
  return Boolean((data as { opted_out_at?: string | null } | null)?.opted_out_at)
}

/**
 * Throws `ContactOptedOutError` when a one-to-one message (agent, API,
 * automation, flow, AI) must not go to this contact — see
 * `optOutAllowsSend`. Fails closed on database errors.
 */
export async function assertOptOutAllowsSend(
  db: SupabaseClient,
  accountId: string,
  contactId: string,
): Promise<void> {
  const { data, error } = await db
    .from('contacts')
    .select('opted_out_at')
    .eq('id', contactId)
    .eq('account_id', accountId)
    .maybeSingle()
  if (error) {
    if (isMissingColumn(error)) return
    throw new Error(`opt-out check failed: ${error.message ?? 'unknown error'}`)
  }
  const optedOutAt = (data as { opted_out_at?: string | null } | null)?.opted_out_at
  if (!optedOutAt) return

  const { data: conv, error: convError } = await db
    .from('conversations')
    .select('last_inbound_at')
    .eq('account_id', accountId)
    .eq('contact_id', contactId)
    .order('last_inbound_at', { ascending: false, nullsFirst: false })
    .limit(1)
    .maybeSingle()
  if (convError) {
    throw new Error(`opt-out check failed: ${convError.message ?? 'unknown error'}`)
  }
  const lastInboundAt = (conv as { last_inbound_at?: string | null } | null)?.last_inbound_at
  if (!optOutAllowsSend(optedOutAt, lastInboundAt)) {
    throw new ContactOptedOutError()
  }
}

/** Records a STOP / START. Never throws; a failed write is logged. */
export async function setContactOptOut(
  db: SupabaseClient,
  accountId: string,
  contactId: string,
  optedOut: boolean,
  source: 'keyword' | 'manual',
): Promise<void> {
  const patch = optedOut
    ? { opted_out_at: new Date().toISOString(), opted_out_source: source }
    : { opted_out_at: null, opted_out_source: null }
  try {
    const { error } = await db
      .from('contacts')
      .update(patch)
      .eq('id', contactId)
      .eq('account_id', accountId)
    if (error && !isMissingColumn(error)) {
      console.error('[opt-out] could not update contact:', contactId, error.message)
    }
  } catch (err) {
    console.error('[opt-out] update threw:', contactId, err)
  }
}

/** Digits only, so "+91 98765-43210" and "919876543210" compare equal. */
export function phoneDigits(phone: string | null | undefined): string {
  return (phone ?? '').replace(/\D/gu, '')
}

/**
 * Phone numbers (as digits) of every opted-out contact in the account —
 * for broadcast paths, which address recipients by phone. Opted-out
 * contacts are few, and migration 064 indexes exactly that set.
 */
export async function listOptedOutPhoneDigits(
  db: SupabaseClient,
  accountId: string,
): Promise<Set<string>> {
  const phones = new Set<string>()
  const { data, error } = await db
    .from('contacts')
    .select('phone')
    .eq('account_id', accountId)
    .not('opted_out_at', 'is', null)
  if (error) {
    if (isMissingColumn(error)) return phones
    throw new Error(`opt-out check failed: ${error.message ?? 'unknown error'}`)
  }
  for (const row of (data ?? []) as { phone: string | null }[]) {
    const digits = phoneDigits(row.phone)
    if (digits) phones.add(digits)
  }
  return phones
}

export const OPTED_OUT_RECIPIENT_ERROR = 'Not sent: this contact replied STOP'

/**
 * Of the given contact ids, the ones that have opted out — for
 * broadcasts, which check a whole audience at once.
 */
export async function filterOptedOutContactIds(
  db: SupabaseClient,
  accountId: string,
  contactIds: string[],
): Promise<Set<string>> {
  const optedOut = new Set<string>()
  if (contactIds.length === 0) return optedOut
  // Chunk to keep the `in (...)` filter well under URL length limits.
  for (let i = 0; i < contactIds.length; i += 200) {
    const chunk = contactIds.slice(i, i + 200)
    const { data, error } = await db
      .from('contacts')
      .select('id')
      .eq('account_id', accountId)
      .in('id', chunk)
      .not('opted_out_at', 'is', null)
    if (error) {
      if (isMissingColumn(error)) return optedOut
      throw new Error(`opt-out check failed: ${error.message ?? 'unknown error'}`)
    }
    for (const row of (data ?? []) as { id: string }[]) optedOut.add(row.id)
  }
  return optedOut
}
