import { utf8Bytes } from './api'

const KINDS = ['comment', 'story_mention', 'story_reply'] as const
type Kind = (typeof KINDS)[number]

export interface RuleInput {
  kind?: string
  name?: string
  keywords?: unknown
  media_id?: string | null
  dm_text?: string
  public_reply_text?: string | null
  enabled?: boolean
}

/** Pure validation shared by create + update. Returns the clean row or an error. */
export function cleanRule(
  input: RuleInput,
  partial: boolean,
): { row: Record<string, unknown> } | { error: string } {
  const row: Record<string, unknown> = {}
  if (!partial || input.kind !== undefined) {
    if (!KINDS.includes(input.kind as Kind)) return { error: 'Pick what the rule reacts to.' }
    row.kind = input.kind
  }
  if (input.name !== undefined) row.name = String(input.name).trim().slice(0, 100)
  if (input.keywords !== undefined) {
    const list = Array.isArray(input.keywords)
      ? input.keywords
      : String(input.keywords ?? '').split(',')
    row.keywords = list
      .map((k) => String(k).trim())
      .filter(Boolean)
      .slice(0, 30)
  }
  if (input.media_id !== undefined) row.media_id = input.media_id?.trim() || null
  if (!partial || input.dm_text !== undefined) {
    const dm = (input.dm_text ?? '').trim()
    if (!dm) return { error: 'Write the DM message.' }
    if (utf8Bytes(dm) > 1000) return { error: 'The DM can be at most 1000 characters.' }
    row.dm_text = dm
  }
  if (input.public_reply_text !== undefined) {
    const pr = (input.public_reply_text ?? '').trim()
    if (utf8Bytes(pr) > 2200) return { error: 'The public reply is too long.' }
    row.public_reply_text = pr || null
  }
  if (input.enabled !== undefined) row.enabled = Boolean(input.enabled)
  return { row }
}
