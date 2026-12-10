/**
 * Lets the Flows engine, automations and the AI auto-reply talk to an
 * Instagram contact. Each WhatsApp engine sender checks
 * `instagramRecipient(contact)` first and, for an Instagram contact,
 * hands the message here instead of to the WhatsApp Cloud API.
 *
 * WhatsApp buttons / lists become Instagram quick replies (tappable
 * chips under the message). The tap comes back with the button id as
 * its payload, so flows route it exactly like a WhatsApp tap.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import type {
  InteractiveButton,
  InteractiveListSection,
  InteractiveMessagePayload,
} from '@/lib/whatsapp/interactive'
import { assertConversationInAccount } from '@/lib/whatsapp/conversation-scope'
import { supabaseAdmin } from '@/lib/flows/admin-client'
import { sendDirectMessage, stripWhatsAppFormatting, type IgOutbound } from './api'
import { loadInstagramConfigForAccount } from './config'
import { findEchoRowToAdopt, numberedChoicesText } from './echo-and-choices'

/** An Instagram-only contact (no phone) → its IGSID; WhatsApp contacts → null. */
export function instagramRecipient(contact: {
  phone?: string | null
  ig_user_id?: string | null
}): string | null {
  const ig = contact.ig_user_id?.trim()
  if (!ig) return null
  return contact.phone?.trim() ? null : ig
}

function joinText(parts: Array<string | undefined | null>): string {
  return parts.map((p) => p?.trim()).filter(Boolean).join('\n\n')
}

/** Pure: WhatsApp-style buttons → Instagram quick replies. */
export function buttonsToQuickReplies(input: {
  bodyText: string
  headerText?: string
  footerText?: string
  buttons: InteractiveButton[]
}): IgOutbound {
  // Choices are also listed as numbers: quick replies don't show on
  // instagram.com or Instagram Lite, where people type "1" instead.
  return {
    kind: 'quick_replies',
    text: joinText([input.headerText, input.bodyText, numberedChoicesText(input.buttons), input.footerText]),
    options: input.buttons.map((b) => ({ title: b.title, payload: b.id })),
  }
}

/** Pure: WhatsApp-style list → Instagram quick replies (descriptions go in the text). */
export function listToQuickReplies(input: {
  bodyText: string
  headerText?: string
  footerText?: string
  sections: InteractiveListSection[]
}): IgOutbound {
  const rows = input.sections.flatMap((s) => s.rows)
  // Numbered choices (with any description) — see buttonsToQuickReplies.
  const choices = numberedChoicesText(
    rows.map((r) => ({ title: r.description?.trim() ? `${r.title} — ${r.description.trim()}` : r.title })),
  )
  return {
    kind: 'quick_replies',
    text: joinText([input.headerText, input.bodyText, choices, input.footerText]),
    options: rows.map((r) => ({ title: r.title, payload: r.id })),
  }
}

export interface InstagramBotSendInput {
  db?: SupabaseClient
  accountId: string
  conversationId: string
  igsid: string
  outbound: IgOutbound
  /** How the message is stored in the Inbox. */
  row: {
    content_type: 'text' | 'image' | 'video' | 'audio' | 'document' | 'interactive'
    content_text: string | null
    media_url?: string | null
    interactive_payload?: InteractiveMessagePayload | null
    ai_generated?: boolean
    sender_type?: 'bot' | 'agent'
  }
}

export async function sendBotViaInstagram(
  input: InstagramBotSendInput,
): Promise<{ whatsapp_message_id: string }> {
  const db = input.db ?? supabaseAdmin()
  await assertConversationInAccount(db, input.conversationId, input.accountId)

  const cfg = await loadInstagramConfigForAccount(db, input.accountId)
  if (!cfg) throw new Error('Instagram is not connected (Settings → Instagram)')

  const mid = await sendDirectMessage(cfg, input.igsid, input.outbound)

  // Save what the customer actually sees: Instagram has no *bold*.
  const contentText = input.row.content_text == null ? null : stripWhatsAppFormatting(input.row.content_text)
  const payload = input.row.interactive_payload
    ? Object.fromEntries(
        Object.entries(input.row.interactive_payload).map(([k, v]) =>
          ['body', 'header', 'footer'].includes(k) && typeof v === 'string' ? [k, stripWhatsAppFormatting(v)] : [k, v],
        ),
      )
    : null

  // Instagram's echo of this message may already be saved as a plain
  // agent row (its mid differs from ours on Unified login): take it over.
  const row = {
    conversation_id: input.conversationId,
    sender_type: input.row.sender_type ?? 'bot',
    content_type: input.row.content_type,
    content_text: contentText,
    media_url: input.row.media_url ?? null,
    interactive_payload: payload,
    ai_generated: input.row.ai_generated ?? false,
    message_id: mid,
    status: 'sent',
  }
  const echoId = await findEchoRowToAdopt(db, input.conversationId, { mid, text: contentText })
  const { error } = echoId
    ? await db.from('messages').update(row).eq('id', echoId)
    : await db.from('messages').upsert(row, { onConflict: 'conversation_id,message_id' })
  if (error) throw new Error(`Sent on Instagram but failed to save: ${error.message}`)

  const now = new Date().toISOString()
  await db
    .from('conversations')
    .update({
      last_message_text: contentText || `[${input.row.content_type}]`,
      last_message_at: now,
      updated_at: now,
    })
    .eq('id', input.conversationId)
    .eq('account_id', input.accountId)

  return { whatsapp_message_id: mid }
}
