import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * WATI-style labels on each chat in the list:
 *  - "Campaign": the contact got one of our broadcasts in the last 7 days
 *    (so this chat is probably a reply to a campaign);
 *  - "Bot": a bot flow is running in this chat right now.
 */
export interface ChatLabels {
  campaign: boolean
  bot: boolean
}

export const CAMPAIGN_LABEL_DAYS = 7

interface ConvRef {
  id: string
  contact_id: string
}

interface RecipientRow {
  contact_id: string
  status: string
  sent_at: string | null
}

interface RunRow {
  conversation_id: string | null
  status: string
}

/** Pure: rows → labels per conversation id. */
export function buildChatLabels(
  conversations: ConvRef[],
  recipients: RecipientRow[],
  runs: RunRow[],
  now: number,
): Map<string, ChatLabels> {
  const since = now - CAMPAIGN_LABEL_DAYS * 24 * 60 * 60 * 1000
  const campaignContacts = new Set(
    recipients
      .filter(
        (r) =>
          r.sent_at &&
          r.status !== 'failed' &&
          r.status !== 'pending' &&
          new Date(r.sent_at).getTime() >= since,
      )
      .map((r) => r.contact_id),
  )
  const botConvs = new Set(
    runs.filter((r) => r.status === 'active' && r.conversation_id).map((r) => r.conversation_id as string),
  )
  const out = new Map<string, ChatLabels>()
  for (const c of conversations) {
    const labels = { campaign: campaignContacts.has(c.contact_id), bot: botConvs.has(c.id) }
    if (labels.campaign || labels.bot) out.set(c.id, labels)
  }
  return out
}

const CHUNK = 200

/** Loads the rows for the given chats (best-effort: errors → no labels). */
export async function loadChatLabels(
  db: SupabaseClient,
  conversations: ConvRef[],
  now = Date.now(),
): Promise<Map<string, ChatLabels>> {
  if (conversations.length === 0) return new Map()
  const since = new Date(now - CAMPAIGN_LABEL_DAYS * 24 * 60 * 60 * 1000).toISOString()
  const recipients: RecipientRow[] = []
  const runs: RunRow[] = []
  for (let i = 0; i < conversations.length; i += CHUNK) {
    const part = conversations.slice(i, i + CHUNK)
    const [rec, run] = await Promise.all([
      db
        .from('broadcast_recipients')
        .select('contact_id, status, sent_at')
        .in('contact_id', part.map((c) => c.contact_id))
        .gte('sent_at', since),
      db
        .from('flow_runs')
        .select('conversation_id, status')
        .eq('status', 'active')
        .in('conversation_id', part.map((c) => c.id)),
    ])
    if (rec.data) recipients.push(...(rec.data as RecipientRow[]))
    if (run.data) runs.push(...(run.data as RunRow[]))
  }
  return buildChatLabels(conversations, recipients, runs, now)
}
