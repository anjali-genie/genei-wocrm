import type { ChatMessage } from './types'

/** How many recent messages the summary reads. */
export const SUMMARY_MESSAGE_LIMIT = 80

export interface SummaryRow {
  sender_type: string
  content_type: string
  content_text: string | null
}

/**
 * One transcript block ("Customer: …" / "Business: …") sent as a single
 * user turn. Passing the chat as alternating roles would make the model
 * answer the customer instead of summarising.
 */
export function buildSummaryTranscript(rows: SummaryRow[], contactName?: string | null): string {
  const who = contactName?.trim() || 'Customer'
  return rows
    .filter((r) => r.content_text && r.content_text.trim())
    .map((r) => {
      const speaker = r.sender_type === 'customer' ? who : r.sender_type === 'bot' ? 'Bot' : 'Business'
      const text = r.content_text!.trim().replace(/\s+/g, ' ')
      const tag = r.content_type === 'text' ? '' : ` [${r.content_type}]`
      return `${speaker}${tag}: ${text}`
    })
    .join('\n')
}

export const SUMMARY_SYSTEM_PROMPT = [
  'You summarise a customer chat for a teammate who is about to take it over.',
  'Write 3 to 5 short bullet points starting with "- ", in plain text (no markdown bold or headings):',
  '- who the customer is and what they want',
  '- key details they gave (for property: area, budget, buy or rent, size/BHK, move-in date)',
  '- what the business already answered or promised',
  '- what is still open, and the best next step',
  'Only use facts from the chat; if something is unknown, leave it out. Write in English.',
].join('\n')

export function buildSummaryMessages(transcript: string): ChatMessage[] {
  return [{ role: 'user', content: `Chat transcript (oldest first):\n\n${transcript}\n\nSummarise it.` }]
}
