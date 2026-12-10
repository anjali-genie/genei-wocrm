/**
 * Sends an Inbox reply to an Instagram conversation. Called from
 * `sendMessageToConversation` when `conversation.channel === 'instagram'`,
 * so the Inbox, the public API and the send route need no changes.
 *
 * Supported: text, image, video, audio, document (as a file).
 * Not supported on Instagram: WhatsApp templates and interactive
 * button/list messages.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { supabaseAdmin } from '@/lib/flows/admin-client'
import { InstagramApiError, IG_MAX_TEXT_BYTES, sendDirectMessage, stripWhatsAppFormatting, utf8Bytes, type IgOutbound } from './api'
import { loadInstagramConfigForAccount } from './config'
import { findEchoRowToAdopt } from './echo-and-choices'

export class InstagramSendError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
  ) {
    super(message)
    this.name = 'InstagramSendError'
  }
}

export interface InstagramSendInput {
  conversationId: string
  contactId: string
  igUserId: string | null | undefined
  messageType: string
  contentText?: string | null
  mediaUrl?: string | null
  senderId?: string | null
  replyToMessageId?: string | null
}

/** Pure: Inbox message → Instagram payload, or an error message. */
export function toInstagramOutbound(
  messageType: string,
  contentText?: string | null,
  mediaUrl?: string | null,
): IgOutbound | { error: string } {
  if (messageType === 'text') {
    const text = (contentText ?? '').trim()
    if (!text) return { error: 'Message text is empty' }
    if (utf8Bytes(text) > IG_MAX_TEXT_BYTES) {
      return { error: 'Instagram messages can be at most 1000 characters' }
    }
    return { kind: 'text', text }
  }
  if (['image', 'video', 'audio', 'document'].includes(messageType)) {
    if (!mediaUrl) return { error: 'Media URL is missing' }
    return { kind: messageType === 'document' ? 'file' : (messageType as 'image' | 'video' | 'audio'), url: mediaUrl }
  }
  return { error: 'Templates and button messages are WhatsApp-only. Send a normal text instead.' }
}

export async function sendInstagramToConversation(
  db: SupabaseClient,
  accountId: string,
  input: InstagramSendInput,
): Promise<{ messageId: string; whatsappMessageId: string }> {
  if (!input.igUserId) {
    throw new InstagramSendError('no_recipient', 'This contact has no Instagram id', 400)
  }
  const outbound = toInstagramOutbound(input.messageType, input.contentText, input.mediaUrl)
  if ('error' in outbound) throw new InstagramSendError('unsupported', outbound.error, 400)

  const cfg = await loadInstagramConfigForAccount(supabaseAdmin(), accountId)
  if (!cfg) {
    throw new InstagramSendError('not_connected', 'Instagram is not connected (Settings → Instagram)', 400)
  }

  let mid: string
  try {
    mid = await sendDirectMessage(cfg, input.igUserId, outbound)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    // 10 / 2534022 = outside the 24h window; surface Meta's text as-is.
    const status = err instanceof InstagramApiError && err.status && err.status < 500 ? 400 : 502
    throw new InstagramSendError('instagram_error', `Instagram: ${msg}`, status)
  }

  const text = outbound.kind === 'text' ? outbound.text : (input.contentText ?? null)
  // Upsert on the mid: Instagram's echo webhook for this same message may
  // land first; ours then overwrites it with the agent's sender_id.
  const saved = {
    conversation_id: input.conversationId,
    sender_type: 'agent',
    sender_id: input.senderId ?? null,
    content_type: input.messageType,
    content_text: text == null ? text : stripWhatsAppFormatting(text),
    media_url: 'url' in outbound ? outbound.url : null,
    message_id: mid,
    status: 'sent',
    reply_to_message_id: input.replyToMessageId || null,
  }
  // On Unified login the echo's mid differs from ours: adopt that row.
  const echoId = await findEchoRowToAdopt(db, input.conversationId, { mid, text: saved.content_text })
  const { data: row, error } = echoId
    ? await db.from('messages').update(saved).eq('id', echoId).select('id').single()
    : await db
        .from('messages')
        .upsert(saved, { onConflict: 'conversation_id,message_id' })
        .select('id')
        .single()
  if (error || !row) {
    throw new InstagramSendError(
      'db_error',
      `Message sent to Instagram but failed to save: ${error?.message ?? 'no row'}`,
      500,
    )
  }

  const now = new Date().toISOString()
  await db
    .from('conversations')
    .update({
      last_message_text: text || `[${input.messageType}]`,
      last_message_at: now,
      updated_at: now,
    })
    .eq('id', input.conversationId)

  return { messageId: row.id as string, whatsappMessageId: mid }
}
