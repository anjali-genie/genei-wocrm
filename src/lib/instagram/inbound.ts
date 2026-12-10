/**
 * Turns an Instagram `messages` webhook into Inbox rows.
 *
 * Payload (object = 'instagram'):
 *   entry[].id          → our professional account's IG user id
 *   entry[].messaging[] → { sender:{id}, recipient:{id}, timestamp, message }
 * The dashboard "Test" button sends the same event as
 *   entry[].changes[] → { field:'messages', value:{ sender, recipient, ... } }
 * so both shapes are accepted.
 *
 * Customer DMs become `sender_type: 'customer'` messages. Echoes (DMs
 * the account itself sent — from the Instagram app, or from this CRM)
 * are stored as agent messages so a reply typed on the phone still
 * shows in the thread; a CRM send writes the same mid first, so its
 * echo is ignored as a duplicate.
 *
 * Bots / automations / AI do not run on Instagram yet: their send
 * paths are WhatsApp-only.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { isUniqueViolation } from '@/lib/contacts/dedupe'
import { reopenClosedConversation } from '@/lib/conversations/reopen'
import { fetchProfile } from './api'
import { loadInstagramConfigByIgUserId, type LoadedInstagramConfig } from './config'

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
  }
}

interface IgWebhookBody {
  object?: string
  entry?: Array<{
    id?: string
    messaging?: IgMessagingEvent[]
    changes?: Array<{ field?: string; value?: IgMessagingEvent }>
  }>
}

type ContentType = 'text' | 'image' | 'video' | 'audio' | 'document'

export interface ParsedIgMessage {
  mid: string
  /** true when our own account sent it (echo). */
  fromBusiness: boolean
  /** The customer's IGSID (the other side of the chat). */
  customerId: string
  contentType: ContentType
  text: string | null
  mediaUrl: string | null
  createdAt: string
  /** Short text for the conversation list preview. */
  preview: string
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

/** Pure: one webhook event → the row we store, or null to skip it. */
export function parseIgMessagingEvent(
  event: IgMessagingEvent,
  businessIgId: string,
): ParsedIgMessage | null {
  const m = event.message
  if (!m?.mid || m.is_deleted) return null
  const senderId = event.sender?.id
  const recipientId = event.recipient?.id
  if (!senderId || !recipientId) return null

  const fromBusiness = Boolean(m.is_echo) || senderId === businessIgId
  const customerId = fromBusiness ? recipientId : senderId
  if (!customerId || customerId === businessIgId) return null

  const att = m.attachments?.[0]
  const attType = att?.type ?? ''
  let contentType: ContentType = 'text'
  let mediaUrl: string | null = null
  let text: string | null = m.text?.trim() ? m.text : null

  if (att) {
    const mapped = ATTACHMENT_TYPES[attType]
    if (mapped && att.payload?.url) {
      contentType = mapped
      mediaUrl = att.payload.url
    } else {
      // share / reel / story_mention / ig_reel etc. — keep as text with link.
      const label = attType ? attType.replace(/_/g, ' ') : 'attachment'
      text = [text, `[${label}]${att.payload?.url ? ` ${att.payload.url}` : ''}`]
        .filter(Boolean)
        .join('\n')
    }
  }
  if (!text && !mediaUrl) {
    if (m.is_unsupported) text = '[unsupported message]'
    else return null
  }

  return {
    mid: m.mid,
    fromBusiness,
    customerId,
    contentType,
    text,
    mediaUrl,
    createdAt: toIso(event.timestamp),
    preview: text ?? `[${contentType}]`,
  }
}

/** Pure: flatten both payload shapes into (business id, event) pairs. */
export function collectIgEvents(body: unknown): Array<{ businessId: string; event: IgMessagingEvent }> {
  const b = body as IgWebhookBody
  if (b?.object !== 'instagram' || !Array.isArray(b.entry)) return []
  const out: Array<{ businessId: string; event: IgMessagingEvent }> = []
  for (const entry of b.entry) {
    if (!entry?.id) continue
    for (const ev of entry.messaging ?? []) out.push({ businessId: entry.id, event: ev })
    for (const ch of entry.changes ?? []) {
      if (ch?.field === 'messages' && ch.value) out.push({ businessId: entry.id, event: ch.value })
    }
  }
  return out
}

async function findOrCreateIgContact(
  admin: SupabaseClient,
  cfg: LoadedInstagramConfig,
  igsid: string,
): Promise<{ id: string }> {
  const find = () =>
    admin
      .from('contacts')
      .select('id, name, ig_username')
      .eq('account_id', cfg.account_id)
      .eq('ig_user_id', igsid)
      .maybeSingle()

  const { data: existing } = await find()
  if (existing) {
    if (!existing.ig_username) {
      const profile = await fetchProfile(cfg.token, igsid)
      if (profile?.username || profile?.name) {
        await admin
          .from('contacts')
          .update({
            ig_username: profile.username ?? null,
            ...(existing.name ? {} : { name: profile.name || profile.username || null }),
            updated_at: new Date().toISOString(),
          })
          .eq('id', existing.id)
      }
    }
    return { id: existing.id as string }
  }

  const profile = await fetchProfile(cfg.token, igsid)
  const { data: created, error } = await admin
    .from('contacts')
    .insert({
      account_id: cfg.account_id,
      user_id: cfg.user_id,
      phone: '',
      ig_user_id: igsid,
      ig_username: profile?.username ?? null,
      name: profile?.name || (profile?.username ? `@${profile.username}` : null),
    })
    .select('id')
    .single()
  if (created) return { id: created.id as string }
  if (isUniqueViolation(error)) {
    const { data: raced } = await find()
    if (raced) return { id: raced.id as string }
  }
  throw new Error(`instagram contact insert failed: ${error?.message ?? 'unknown'}`)
}

async function findOrCreateIgConversation(
  admin: SupabaseClient,
  cfg: LoadedInstagramConfig,
  contactId: string,
): Promise<{ id: string; status: string | null }> {
  const find = () =>
    admin
      .from('conversations')
      .select('id, status')
      .eq('account_id', cfg.account_id)
      .eq('contact_id', contactId)
      .order('created_at', { ascending: true })
      .limit(1)
      .maybeSingle()

  const { data: existing } = await find()
  if (existing) return existing as { id: string; status: string | null }

  const { data: created, error } = await admin
    .from('conversations')
    .insert({
      account_id: cfg.account_id,
      user_id: cfg.user_id,
      contact_id: contactId,
      channel: 'instagram',
    })
    .select('id, status')
    .single()
  if (created) return created as { id: string; status: string | null }
  if (isUniqueViolation(error)) {
    const { data: raced } = await find()
    if (raced) return raced as { id: string; status: string | null }
  }
  throw new Error(`instagram conversation insert failed: ${error?.message ?? 'unknown'}`)
}

async function storeIgMessage(
  admin: SupabaseClient,
  cfg: LoadedInstagramConfig,
  msg: ParsedIgMessage,
): Promise<'stored' | 'duplicate'> {
  const contact = await findOrCreateIgContact(admin, cfg, msg.customerId)
  const conversation = await findOrCreateIgConversation(admin, cfg, contact.id)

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
        status: msg.fromBusiness ? 'sent' : 'delivered',
        created_at: msg.createdAt,
      },
      { onConflict: 'conversation_id,message_id', ignoreDuplicates: true },
    )
    .select('id')
  if (error) throw new Error(`instagram message insert failed: ${error.message}`)
  if (!inserted || inserted.length === 0) return 'duplicate'

  if (msg.fromBusiness) {
    await admin
      .from('conversations')
      .update({
        last_message_text: msg.preview,
        last_message_at: msg.createdAt,
        updated_at: new Date().toISOString(),
      })
      .eq('id', conversation.id)
    return 'stored'
  }

  const { error: bumpErr } = await admin.rpc('bump_conversation_on_inbound', {
    p_conversation_id: conversation.id,
    p_last_message_text: msg.preview,
  })
  if (bumpErr) console.error('[instagram] bump_conversation_on_inbound failed:', bumpErr.message)
  await reopenClosedConversation(admin, conversation)
  return 'stored'
}

/** Processes one webhook body. Throws on a DB failure so the event is retried. */
export async function processInstagramWebhook(
  admin: SupabaseClient,
  body: unknown,
): Promise<{ stored: number; skipped: number }> {
  let stored = 0
  let skipped = 0
  const configs = new Map<string, LoadedInstagramConfig | null>()

  for (const { businessId, event } of collectIgEvents(body)) {
    if (!configs.has(businessId)) {
      configs.set(businessId, await loadInstagramConfigByIgUserId(admin, businessId))
    }
    const cfg = configs.get(businessId)
    if (!cfg) {
      console.warn('[instagram] webhook for an account that is not connected:', businessId)
      skipped++
      continue
    }
    const parsed = parseIgMessagingEvent(event, cfg.ig_user_id)
    if (!parsed) {
      skipped++
      continue
    }
    const result = await storeIgMessage(admin, cfg, parsed)
    if (result === 'stored') stored++
    else skipped++
  }
  return { stored, skipped }
}
