/**
 * Turns Instagram webhooks into Inbox rows and automatic replies.
 *
 * Payload (object = 'instagram'):
 *   entry[].id          → our professional account's IG user id
 *   entry[].messaging[] → DMs, echoes, quick-reply taps, ice-breaker
 *                         taps (postback) and ad referrals
 *   entry[].changes[]   → field 'comments' (comment → DM rules), and
 *                         field 'messages' from the dashboard "Test" button
 *
 * What happens to a customer DM, in order:
 *   1. stored in the Inbox (contact keyed by IGSID, channel 'instagram')
 *   2. story mention / story reply → that auto-reply rule, if any
 *   3. ice-breaker tap with a saved answer → the answer
 *   4. otherwise the same bots as WhatsApp: Flows, waiting automations,
 *      automation triggers, then the AI auto-reply. Their sends reach
 *      Instagram through src/lib/instagram/bot-send.ts.
 *
 * Echoes (DMs the account itself sent, from the Instagram app or this
 * CRM) are stored as agent messages; a CRM send writes the same mid
 * first, so its echo is ignored as a duplicate.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { isUniqueViolation } from '@/lib/contacts/dedupe'
import { reopenClosedConversation } from '@/lib/conversations/reopen'
import { claimFirstInboundMessage } from '@/lib/conversations/first-inbound'
import { dispatchInboundToFlows } from '@/lib/flows/engine'
import { resumeAwaitingReply, runAutomationsForTrigger } from '@/lib/automations/engine'
import { dispatchInboundToAiReply } from '@/lib/ai/auto-reply'
import { fetchProfile, replyToComment, sendDirectMessage, stripWhatsAppFormatting } from './api'
import { echoAlreadySaved, typedReplyToChoice } from './echo-and-choices'
import { loadInstagramConfigByIgUserId, type LoadedInstagramConfig } from './config'
import { sendBotViaInstagram } from './bot-send'

// ============================================================
// Webhook shapes
// ============================================================

export interface IgReferral {
  ref?: string
  ad_id?: string
  source?: string
  type?: string
  ads_context_data?: { ad_title?: string; photo_url?: string; video_url?: string }
}

export interface IgMessagingEvent {
  sender?: { id?: string }
  recipient?: { id?: string }
  timestamp?: number | string
  message?: {
    mid?: string
    text?: string
    is_echo?: boolean
    is_deleted?: boolean
    is_unsupported?: boolean
    attachments?: Array<{ type?: string; payload?: { url?: string } }>
    quick_reply?: { payload?: string }
    reply_to?: { story?: { url?: string; id?: string }; mid?: string }
    referral?: IgReferral
  }
  postback?: { mid?: string; title?: string; payload?: string }
  referral?: IgReferral
}

export interface IgCommentValue {
  id?: string
  text?: string
  parent_id?: string
  from?: { id?: string; username?: string }
  media?: { id?: string; media_product_type?: string }
}

interface IgWebhookBody {
  object?: string
  entry?: Array<{
    id?: string
    messaging?: IgMessagingEvent[]
    changes?: Array<{ field?: string; value?: unknown }>
  }>
}

type ContentType = 'text' | 'image' | 'video' | 'audio' | 'document'

export interface StoredReferral {
  source: string | null
  type: string | null
  ad_id: string | null
  ref: string | null
  ad_title: string | null
  photo_url: string | null
  video_url: string | null
  at: string
}

export interface ParsedIgMessage {
  /** 'message' = DM or tap, 'postback' = ice-breaker tap, 'referral' = ad open with no message. */
  type: 'message' | 'postback' | 'referral'
  mid: string | null
  /** true when our own account sent it (echo). */
  fromBusiness: boolean
  /** The customer's IGSID (the other side of the chat). */
  customerId: string
  contentType: ContentType
  /** What the Inbox shows. */
  text: string | null
  /** What the bots see (the customer's own words, without labels). */
  botText: string
  mediaUrl: string | null
  createdAt: string
  /** Short text for the conversation list preview. */
  preview: string
  /** Quick-reply payload or ice-breaker payload. */
  replyId: string | null
  story: 'mention' | 'reply' | null
  referral: StoredReferral | null
}

const ATTACHMENT_TYPES: Record<string, ContentType> = {
  image: 'image',
  video: 'video',
  audio: 'audio',
  file: 'document',
}

function toIso(ts: number | string | undefined): string {
  const n = Number(ts)
  if (!Number.isFinite(n) || n <= 0) return new Date().toISOString()
  // Instagram sends milliseconds; tolerate seconds too.
  return new Date(n < 1e12 ? n * 1000 : n).toISOString()
}

export function toStoredReferral(r: IgReferral | undefined, at: string): StoredReferral | null {
  if (!r || (!r.ad_id && !r.ref && !r.source)) return null
  return {
    source: r.source ?? null,
    type: r.type ?? null,
    ad_id: r.ad_id ?? null,
    ref: r.ref ?? null,
    ad_title: r.ads_context_data?.ad_title ?? null,
    photo_url: r.ads_context_data?.photo_url ?? null,
    video_url: r.ads_context_data?.video_url ?? null,
    at,
  }
}

/** Pure: one messaging event → what we store and act on, or null to skip it. */
export function parseIgMessagingEvent(
  event: IgMessagingEvent,
  businessIgId: string,
): ParsedIgMessage | null {
  const senderId = event.sender?.id
  const recipientId = event.recipient?.id
  if (!senderId || !recipientId) return null
  const createdAt = toIso(event.timestamp)
  const m = event.message
  const referral = toStoredReferral(event.referral ?? m?.referral, createdAt)

  // Ice-breaker (or other button) tap → a postback, not a message.
  if (event.postback) {
    const title = event.postback.title?.trim() || event.postback.payload || ''
    if (!title || senderId === businessIgId) return null
    return {
      type: 'postback',
      mid: event.postback.mid ?? null,
      fromBusiness: false,
      customerId: senderId,
      contentType: 'text',
      text: title,
      botText: title,
      mediaUrl: null,
      createdAt,
      preview: title,
      replyId: event.postback.payload ?? null,
      story: null,
      referral,
    }
  }

  // Customer opened the chat from an ad, before typing anything.
  if (!m) {
    if (!referral || senderId === businessIgId) return null
    return {
      type: 'referral',
      mid: null,
      fromBusiness: false,
      customerId: senderId,
      contentType: 'text',
      text: null,
      botText: '',
      mediaUrl: null,
      createdAt,
      preview: '',
      replyId: null,
      story: null,
      referral,
    }
  }

  if (!m.mid || m.is_deleted) return null
  const fromBusiness = Boolean(m.is_echo) || senderId === businessIgId
  const customerId = fromBusiness ? recipientId : senderId
  if (!customerId || customerId === businessIgId) return null

  const ownText = m.text?.trim() ? m.text : null
  const att = m.attachments?.[0]
  const attType = att?.type ?? ''
  let contentType: ContentType = 'text'
  let mediaUrl: string | null = null
  let text: string | null = ownText
  let story: ParsedIgMessage['story'] = null

  if (attType === 'story_mention') {
    story = 'mention'
    text = ['📸 Mentioned you in their story', att?.payload?.url].filter(Boolean).join('\n')
  } else if (att) {
    const mapped = ATTACHMENT_TYPES[attType]
    if (mapped && att.payload?.url) {
      contentType = mapped
      mediaUrl = att.payload.url
    } else {
      // share / reel / ig_reel etc. — keep as text with link.
      const label = attType ? attType.replace(/_/g, ' ') : 'attachment'
      text = [text, `[${label}]${att.payload?.url ? ` ${att.payload.url}` : ''}`]
        .filter(Boolean)
        .join('\n')
    }
  }
  if (m.reply_to?.story) {
    story = story ?? 'reply'
    text = `↩️ Replied to your story: ${text ?? ''}`.trim()
  }
  if (!text && !mediaUrl) {
    if (m.is_unsupported) text = '[unsupported message]'
    else return null
  }

  return {
    type: 'message',
    mid: m.mid,
    fromBusiness,
    customerId,
    contentType,
    text,
    botText: ownText ?? '',
    mediaUrl,
    createdAt,
    preview: text ?? `[${contentType}]`,
    replyId: m.quick_reply?.payload ?? null,
    story,
    referral,
  }
}

export type IgWebhookItem =
  | { businessId: string; kind: 'messaging'; event: IgMessagingEvent }
  | { businessId: string; kind: 'comment'; comment: IgCommentValue }

/** Pure: flatten a webhook body into the things we act on. */
export function collectIgItems(body: unknown): IgWebhookItem[] {
  const b = body as IgWebhookBody
  if (b?.object !== 'instagram' || !Array.isArray(b.entry)) return []
  const out: IgWebhookItem[] = []
  for (const entry of b.entry) {
    if (!entry?.id) continue
    for (const ev of entry.messaging ?? []) {
      out.push({ businessId: entry.id, kind: 'messaging', event: ev })
    }
    for (const ch of entry.changes ?? []) {
      if (!ch?.value) continue
      if (ch.field === 'messages') {
        out.push({ businessId: entry.id, kind: 'messaging', event: ch.value as IgMessagingEvent })
      } else if (ch.field === 'comments') {
        out.push({ businessId: entry.id, kind: 'comment', comment: ch.value as IgCommentValue })
      }
    }
  }
  return out
}

/** Back-compat helper used by tests: only the messaging events. */
export function collectIgEvents(body: unknown): Array<{ businessId: string; event: IgMessagingEvent }> {
  return collectIgItems(body).flatMap((i) =>
    i.kind === 'messaging' ? [{ businessId: i.businessId, event: i.event }] : [],
  )
}

// ============================================================
// Auto-reply rules
// ============================================================

export interface AutoReplyRule {
  id: string
  kind: 'comment' | 'story_mention' | 'story_reply'
  keywords: string[]
  media_id: string | null
  dm_text: string
  public_reply_text: string | null
  enabled: boolean
  created_at?: string
}

/**
 * Pure: the rule a comment fires, or null. Most specific wins: a rule
 * for this exact post beats an all-posts rule, and a keyword rule beats
 * a catch-all (empty keywords) rule.
 */
export function matchCommentRule(
  rules: AutoReplyRule[],
  comment: { text: string; mediaId: string | null },
): AutoReplyRule | null {
  const text = comment.text.toLowerCase()
  const candidates = rules.filter((r) => {
    if (!r.enabled || r.kind !== 'comment') return false
    if (r.media_id && r.media_id !== comment.mediaId) return false
    const kws = r.keywords.map((k) => k.trim().toLowerCase()).filter(Boolean)
    return kws.length === 0 || kws.some((k) => text.includes(k))
  })
  const score = (r: AutoReplyRule) =>
    (r.media_id ? 2 : 0) + (r.keywords.some((k) => k.trim()) ? 1 : 0)
  candidates.sort((a, b) => score(b) - score(a))
  return candidates[0] ?? null
}

/** Pure: fill {name} / {username} in a reply text. */
export function fillReplyText(template: string, who: { name?: string | null; username?: string | null }): string {
  const name = who.name?.trim() || who.username?.trim() || 'there'
  const firstName = who.name?.trim().split(/\s+/)[0] || name
  return template
    .replace(/\{first_name\}/gi, firstName)
    .replace(/\{name\}/gi, name)
    .replace(/\{username\}/gi, who.username?.trim() ? `@${who.username.trim()}` : name)
}

async function loadRules(
  admin: SupabaseClient,
  accountId: string,
  kind: AutoReplyRule['kind'],
): Promise<AutoReplyRule[]> {
  const { data } = await admin
    .from('instagram_auto_replies')
    .select('id, kind, keywords, media_id, dm_text, public_reply_text, enabled, created_at')
    .eq('account_id', accountId)
    .eq('kind', kind)
    .eq('enabled', true)
    .order('created_at', { ascending: true })
  return (data as AutoReplyRule[] | null) ?? []
}

/** Claims a dedupe key; false when this auto-reply already happened. */
async function claimAutoReply(
  admin: SupabaseClient,
  row: {
    dedupe_key: string
    account_id: string
    rule_id: string
    ig_user_id?: string | null
    ig_username?: string | null
    media_id?: string | null
    comment_text?: string | null
  },
): Promise<boolean> {
  const { error } = await admin.from('instagram_auto_reply_log').insert(row)
  if (!error) return true
  if (isUniqueViolation(error)) return false
  throw new Error(`instagram auto-reply log insert failed: ${error.message}`)
}

async function finishAutoReply(
  admin: SupabaseClient,
  dedupeKey: string,
  ruleId: string,
  error: unknown,
): Promise<void> {
  await admin
    .from('instagram_auto_reply_log')
    .update({
      status: error ? 'failed' : 'sent',
      error: error ? (error instanceof Error ? error.message : String(error)).slice(0, 1000) : null,
    })
    .eq('dedupe_key', dedupeKey)
  if (!error) {
    const { data } = await admin
      .from('instagram_auto_replies')
      .select('fired_count')
      .eq('id', ruleId)
      .maybeSingle()
    await admin
      .from('instagram_auto_replies')
      .update({ fired_count: ((data?.fired_count as number) ?? 0) + 1 })
      .eq('id', ruleId)
  }
}

// ============================================================
// Contacts and conversations
// ============================================================

interface IgContact {
  id: string
  name: string | null
  ig_username: string | null
  wasCreated: boolean
}

async function findOrCreateIgContact(
  admin: SupabaseClient,
  cfg: LoadedInstagramConfig,
  igsid: string,
  knownUsername?: string | null,
): Promise<IgContact> {
  const find = () =>
    admin
      .from('contacts')
      .select('id, name, ig_username')
      .eq('account_id', cfg.account_id)
      .eq('ig_user_id', igsid)
      .maybeSingle()

  const { data: existing } = await find()
  if (existing) {
    let name = (existing.name as string | null) ?? null
    let username = (existing.ig_username as string | null) ?? null
    if (!username) {
      const profile = knownUsername
        ? { username: knownUsername, name: undefined }
        : await fetchProfile(cfg, igsid)
      if (profile && (profile.username || profile.name)) {
        username = profile.username ?? null
        if (!name) name = profile.name || (username ? `@${username}` : null)
        await admin
          .from('contacts')
          .update({ ig_username: username, name, updated_at: new Date().toISOString() })
          .eq('id', existing.id)
      }
    }
    return { id: existing.id as string, name, ig_username: username, wasCreated: false }
  }

  const profile = await fetchProfile(cfg, igsid)
  const username = profile?.username ?? knownUsername ?? null
  const name = profile?.name || (username ? `@${username}` : null)
  const { data: created, error } = await admin
    .from('contacts')
    .insert({
      account_id: cfg.account_id,
      user_id: cfg.user_id,
      phone: '',
      ig_user_id: igsid,
      ig_username: username,
      name,
    })
    .select('id')
    .single()
  if (created) return { id: created.id as string, name, ig_username: username, wasCreated: true }
  if (isUniqueViolation(error)) {
    const { data: raced } = await find()
    if (raced) {
      return {
        id: raced.id as string,
        name: (raced.name as string | null) ?? null,
        ig_username: (raced.ig_username as string | null) ?? null,
        wasCreated: false,
      }
    }
  }
  throw new Error(`instagram contact insert failed: ${error?.message ?? 'unknown'}`)
}

interface IgConversation {
  id: string
  status: string | null
  first_inbound_at: string | null
}

async function findOrCreateIgConversation(
  admin: SupabaseClient,
  cfg: LoadedInstagramConfig,
  contactId: string,
): Promise<IgConversation> {
  const find = () =>
    admin
      .from('conversations')
      .select('id, status, first_inbound_at')
      .eq('account_id', cfg.account_id)
      .eq('contact_id', contactId)
      .order('created_at', { ascending: true })
      .limit(1)
      .maybeSingle()

  const { data: existing } = await find()
  if (existing) return existing as IgConversation

  const { data: created, error } = await admin
    .from('conversations')
    .insert({
      account_id: cfg.account_id,
      user_id: cfg.user_id,
      contact_id: contactId,
      channel: 'instagram',
    })
    .select('id, status, first_inbound_at')
    .single()
  if (created) return created as IgConversation
  if (isUniqueViolation(error)) {
    const { data: raced } = await find()
    if (raced) return raced as IgConversation
  }
  throw new Error(`instagram conversation insert failed: ${error?.message ?? 'unknown'}`)
}

// ============================================================
// Messages
// ============================================================

async function storeIgMessage(
  admin: SupabaseClient,
  cfg: LoadedInstagramConfig,
  msg: ParsedIgMessage,
): Promise<{ stored: boolean; contact: IgContact; conversation: IgConversation }> {
  const contact = await findOrCreateIgContact(admin, cfg, msg.customerId)
  const conversation = await findOrCreateIgConversation(admin, cfg, contact.id)

  if (msg.referral) {
    await admin.from('conversations').update({ referral: msg.referral }).eq('id', conversation.id)
  }
  if (msg.type === 'referral' || !msg.mid) {
    return { stored: false, contact, conversation }
  }
  // Echo of a message the CRM itself sent and already saved (different
  // mid on Unified login) — storing it would show the message twice.
  if (msg.fromBusiness && (await echoAlreadySaved(admin, conversation.id, { mid: msg.mid, text: msg.text }))) {
    return { stored: false, contact, conversation }
  }

  const { data: inserted, error } = await admin
    .from('messages')
    .upsert(
      {
        conversation_id: conversation.id,
        sender_type: msg.fromBusiness ? 'agent' : 'customer',
        content_type: msg.contentType,
        content_text: msg.text,
        media_url: msg.mediaUrl,
        message_id: msg.mid,
        interactive_reply_id: msg.replyId,
        status: msg.fromBusiness ? 'sent' : 'delivered',
        created_at: msg.createdAt,
      },
      { onConflict: 'conversation_id,message_id', ignoreDuplicates: true },
    )
    .select('id')
  if (error) throw new Error(`instagram message insert failed: ${error.message}`)
  if (!inserted || inserted.length === 0) return { stored: false, contact, conversation }

  if (msg.fromBusiness) {
    await admin
      .from('conversations')
      .update({
        last_message_text: msg.preview,
        last_message_at: msg.createdAt,
        updated_at: new Date().toISOString(),
      })
      .eq('id', conversation.id)
    return { stored: true, contact, conversation }
  }

  const { error: bumpErr } = await admin.rpc('bump_conversation_on_inbound', {
    p_conversation_id: conversation.id,
    p_last_message_text: msg.preview,
  })
  if (bumpErr) console.error('[instagram] bump_conversation_on_inbound failed:', bumpErr.message)
  await reopenClosedConversation(admin, conversation)
  return { stored: true, contact, conversation }
}

/** Story mention / story reply → the matching rule's DM, at most once a day per person. */
async function runStoryAutoReply(
  admin: SupabaseClient,
  cfg: LoadedInstagramConfig,
  msg: ParsedIgMessage,
  contact: IgContact,
  conversation: IgConversation,
): Promise<boolean> {
  if (!msg.story) return false
  const kind = msg.story === 'mention' ? 'story_mention' : 'story_reply'
  const rule = (await loadRules(admin, cfg.account_id, kind))[0]
  if (!rule) return false
  const day = msg.createdAt.slice(0, 10)
  const key = `${kind}:${msg.customerId}:${day}`
  const claimed = await claimAutoReply(admin, {
    dedupe_key: key,
    account_id: cfg.account_id,
    rule_id: rule.id,
    ig_user_id: msg.customerId,
    ig_username: contact.ig_username,
  })
  if (!claimed) return true
  const text = fillReplyText(rule.dm_text, { name: contact.name, username: contact.ig_username })
  let failure: unknown = null
  try {
    await sendBotViaInstagram({
      db: admin,
      accountId: cfg.account_id,
      conversationId: conversation.id,
      igsid: msg.customerId,
      outbound: { kind: 'text', text },
      row: { content_type: 'text', content_text: text },
    })
  } catch (err) {
    failure = err
    console.error('[instagram] story auto-reply failed:', err)
  }
  await finishAutoReply(admin, key, rule.id, failure)
  return true
}

/** Ice-breaker tap with a saved answer → send it. */
async function runIceBreakerAnswer(
  admin: SupabaseClient,
  cfg: LoadedInstagramConfig,
  msg: ParsedIgMessage,
  conversation: IgConversation,
): Promise<boolean> {
  if (msg.type !== 'postback' || !msg.replyId?.startsWith('ice_')) return false
  const index = Number(msg.replyId.slice(4))
  const answer = cfg.ice_breakers?.[index]?.answer?.trim()
  if (!answer) return false
  try {
    await sendBotViaInstagram({
      db: admin,
      accountId: cfg.account_id,
      conversationId: conversation.id,
      igsid: msg.customerId,
      outbound: { kind: 'text', text: answer },
      row: { content_type: 'text', content_text: answer },
    })
  } catch (err) {
    console.error('[instagram] ice-breaker answer failed:', err)
  }
  return true
}

/** Same bot pipeline as a WhatsApp inbound message. Never throws. */
async function runBots(
  cfg: LoadedInstagramConfig,
  msg: ParsedIgMessage,
  contact: IgContact,
  conversation: IgConversation,
  isFirstInbound: boolean,
): Promise<void> {
  const accountId = cfg.account_id
  const inboundText = msg.botText || (msg.type === 'postback' ? msg.text ?? '' : '')
  const replyId = msg.replyId
  try {
    const flow = await dispatchInboundToFlows({
      accountId,
      userId: cfg.user_id,
      contactId: contact.id,
      conversationId: conversation.id,
      message: replyId
        ? {
            kind: 'interactive_reply',
            reply_id: replyId,
            reply_title: msg.text ?? '',
            meta_message_id: msg.mid ?? '',
          }
        : { kind: 'text', text: inboundText, meta_message_id: msg.mid ?? '' },
      isFirstInboundMessage: isFirstInbound,
    })
    if (flow.consumed) return

    const resumed = await resumeAwaitingReply({
      accountId,
      contactId: contact.id,
      context: {
        message_text: inboundText,
        conversation_id: conversation.id,
        interactive_reply_id: replyId ?? undefined,
      },
    })

    const triggers: Array<
      | 'new_contact_created'
      | 'first_inbound_message'
      | 'new_message_received'
      | 'keyword_match'
      | 'interactive_reply'
    > = []
    if (!resumed) {
      triggers.push('new_message_received', 'keyword_match')
      if (replyId) triggers.push('interactive_reply')
    }
    if (contact.wasCreated) triggers.unshift('new_contact_created')
    if (isFirstInbound) triggers.unshift('first_inbound_message')
    for (const triggerType of triggers) {
      await runAutomationsForTrigger({
        accountId,
        triggerType,
        contactId: contact.id,
        context: {
          message_text: inboundText,
          conversation_id: conversation.id,
          interactive_reply_id: replyId ?? undefined,
        },
      }).catch((err) => console.error('[instagram] automation dispatch failed:', err))
    }

    if (!resumed && !replyId && inboundText.trim()) {
      await dispatchInboundToAiReply({
        accountId,
        conversationId: conversation.id,
        contactId: contact.id,
        configOwnerUserId: cfg.user_id,
      })
    }
  } catch (err) {
    console.error('[instagram] bot dispatch failed:', err)
  }
}

async function handleMessagingEvent(
  admin: SupabaseClient,
  cfg: LoadedInstagramConfig,
  event: IgMessagingEvent,
): Promise<boolean> {
  const msg = parseIgMessagingEvent(event, cfg.ig_user_id)
  if (!msg) return false
  const { stored, contact, conversation } = await storeIgMessage(admin, cfg, msg)
  if (!stored || msg.fromBusiness) return stored

  const isFirstInbound = await claimFirstInboundMessage(admin, conversation, msg.createdAt)
  if (await runStoryAutoReply(admin, cfg, msg, contact, conversation)) return true
  if (await runIceBreakerAnswer(admin, cfg, msg, conversation)) return true
  // A story mention has no words for a bot to answer.
  if (msg.story === 'mention') return true
  // Typed "1" / "buy property" instead of tapping (no quick replies on
  // instagram.com or Instagram Lite) counts as the tap.
  if (!msg.replyId && msg.botText) {
    const choice = await typedReplyToChoice(admin, conversation.id, msg.botText)
    if (choice) {
      await runBots(cfg, { ...msg, replyId: choice }, contact, conversation, isFirstInbound)
      return true
    }
  }
  await runBots(cfg, msg, contact, conversation, isFirstInbound)
  return true
}

/** Comment on a post/reel → private DM (+ optional public reply). */
async function handleComment(
  admin: SupabaseClient,
  cfg: LoadedInstagramConfig,
  comment: IgCommentValue,
): Promise<boolean> {
  const commentId = comment.id
  const commenterId = comment.from?.id
  if (!commentId || !commenterId) return false
  // Never answer our own replies — that would loop.
  if (commenterId === cfg.ig_user_id) return false
  if (cfg.username && comment.from?.username === cfg.username) return false

  const rules = await loadRules(admin, cfg.account_id, 'comment')
  const rule = matchCommentRule(rules, {
    text: comment.text ?? '',
    mediaId: comment.media?.id ?? null,
  })
  if (!rule) return false

  const key = `comment:${commentId}`
  const claimed = await claimAutoReply(admin, {
    dedupe_key: key,
    account_id: cfg.account_id,
    rule_id: rule.id,
    ig_user_id: commenterId,
    ig_username: comment.from?.username ?? null,
    media_id: comment.media?.id ?? null,
    comment_text: comment.text ?? null,
  })
  if (!claimed) return false

  let failure: unknown = null
  try {
    const contact = await findOrCreateIgContact(admin, cfg, commenterId, comment.from?.username)
    const conversation = await findOrCreateIgConversation(admin, cfg, contact.id)
    const who = { name: contact.name, username: contact.ig_username ?? comment.from?.username }
    const dmText = fillReplyText(rule.dm_text, who)

    // Private reply: addressed to the comment, the only DM Instagram
    // allows before the person has messaged us.
    const mid = await sendDirectMessage(cfg, { comment_id: commentId }, { kind: 'text', text: dmText })
    const note = `💬 Auto-reply to their comment: "${(comment.text ?? '').slice(0, 200)}"`
    await admin.from('messages').upsert(
      {
        conversation_id: conversation.id,
        sender_type: 'bot',
        content_type: 'text',
        content_text: `${stripWhatsAppFormatting(dmText)}\n\n${note}`,
        message_id: mid,
        status: 'sent',
      },
      { onConflict: 'conversation_id,message_id' },
    )
    const now = new Date().toISOString()
    await admin
      .from('conversations')
      .update({ last_message_text: dmText, last_message_at: now, updated_at: now })
      .eq('id', conversation.id)

    if (rule.public_reply_text?.trim()) {
      try {
        await replyToComment(cfg, commentId, fillReplyText(rule.public_reply_text, who))
      } catch (err) {
        console.error('[instagram] public comment reply failed:', err)
      }
    }
  } catch (err) {
    failure = err
    console.error('[instagram] comment auto-DM failed:', err)
  }
  await finishAutoReply(admin, key, rule.id, failure)
  return !failure
}

/** Processes one webhook body. Throws on a DB failure so the event is retried. */
export async function processInstagramWebhook(
  admin: SupabaseClient,
  body: unknown,
): Promise<{ stored: number; skipped: number }> {
  let stored = 0
  let skipped = 0
  const configs = new Map<string, LoadedInstagramConfig | null>()

  for (const item of collectIgItems(body)) {
    if (!configs.has(item.businessId)) {
      configs.set(item.businessId, await loadInstagramConfigByIgUserId(admin, item.businessId))
    }
    const cfg = configs.get(item.businessId)
    if (!cfg) {
      console.warn('[instagram] webhook for an account that is not connected:', item.businessId)
      skipped++
      continue
    }
    const handled =
      item.kind === 'comment'
        ? await handleComment(admin, cfg, item.comment)
        : await handleMessagingEvent(admin, cfg, item.event)
    if (handled) stored++
    else skipped++
  }
  return { stored, skipped }
}
