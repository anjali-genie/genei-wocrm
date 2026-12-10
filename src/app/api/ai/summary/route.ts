import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { loadAiConfig } from '@/lib/ai/config'
import { generateReply } from '@/lib/ai/generate'
import { logAiUsage } from '@/lib/ai/usage'
import { supabaseAdmin } from '@/lib/ai/admin-client'
import { AiError } from '@/lib/ai/types'
import {
  SUMMARY_MESSAGE_LIMIT,
  SUMMARY_SYSTEM_PROMPT,
  buildSummaryMessages,
  buildSummaryTranscript,
  type SummaryRow,
} from '@/lib/ai/summary'
import { getT } from '@/lib/i18n/translate'

const t = getT('Api')

/**
 * POST /api/ai/summary  (agent+)
 *
 * Body: { conversation_id }
 * Returns: { summary } — a few bullet points about the chat, for a
 * teammate taking it over (WATI's "Generate AI Summary"). Read-only:
 * nothing is sent or stored; the agent may save it as a note.
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('agent')

    // Shares the draft limits (same provider key, same kind of call).
    const userLimit = checkRateLimit(`ai-summary:${userId}`, RATE_LIMITS.aiDraft)
    if (!userLimit.success) return rateLimitResponse(userLimit)
    const accountLimit = checkRateLimit(`ai-draft-acct:${accountId}`, RATE_LIMITS.aiDraftAccount)
    if (!accountLimit.success) return rateLimitResponse(accountLimit)

    const body = await request.json().catch(() => null)
    const conversationId =
      body && typeof body.conversation_id === 'string' ? body.conversation_id : ''
    if (!conversationId) {
      return NextResponse.json({ error: t('ai.conversationIdRequired') }, { status: 400 })
    }

    // RLS scopes this to the caller's account.
    const { data: conversation, error: convErr } = await supabase
      .from('conversations')
      .select('id, contact:contacts(name)')
      .eq('id', conversationId)
      .maybeSingle()
    if (convErr) {
      console.error('[ai/summary] conversation lookup error:', convErr)
      return NextResponse.json({ error: t('common.failedToLoadConversation') }, { status: 500 })
    }
    if (!conversation) {
      return NextResponse.json({ error: t('common.conversationNotFound') }, { status: 404 })
    }

    const config = await loadAiConfig(supabase, accountId).catch((err) => {
      console.error('[ai/summary] loadAiConfig error:', err)
      throw new AiError(t('ai.storedKeyUndecryptable'), { code: 'key_decrypt_failed', status: 400 })
    })
    if (!config) {
      return NextResponse.json({ error: t('ai.notConfigured'), code: 'ai_not_configured' }, { status: 400 })
    }

    const { data: rows, error: msgErr } = await supabase
      .from('messages')
      .select('sender_type, content_type, content_text')
      .eq('conversation_id', conversationId)
      .order('created_at', { ascending: false })
      .limit(SUMMARY_MESSAGE_LIMIT)
    if (msgErr) {
      console.error('[ai/summary] messages error:', msgErr)
      return NextResponse.json({ error: t('common.failedToLoadConversation') }, { status: 500 })
    }

    const contact = (conversation as { contact?: { name?: string | null } | null }).contact
    const transcript = buildSummaryTranscript(
      ((rows ?? []) as SummaryRow[]).reverse(),
      contact?.name,
    )
    if (!transcript) {
      return NextResponse.json({ error: t('ai.noMessages'), code: 'no_messages' }, { status: 400 })
    }

    const { text, usage } = await generateReply({
      config,
      systemPrompt: SUMMARY_SYSTEM_PROMPT,
      messages: buildSummaryMessages(transcript),
    })

    try {
      // Logged as a draft: an agent-requested, read-only call.
      void logAiUsage(supabaseAdmin(), {
        accountId,
        conversationId,
        mode: 'draft',
        provider: config.provider,
        model: config.model,
        usage,
      })
    } catch (logErr) {
      console.error('[ai/summary] usage log skipped:', logErr)
    }

    return NextResponse.json({ summary: text.trim() })
  } catch (err) {
    if (err instanceof AiError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.status })
    }
    return toErrorResponse(err)
  }
}
