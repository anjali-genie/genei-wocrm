import { describe, expect, it } from 'vitest'
import { buildSummaryMessages, buildSummaryTranscript } from './summary'

describe('AI summary transcript', () => {
  it('labels speakers and keeps the order', () => {
    const out = buildSummaryTranscript(
      [
        { sender_type: 'customer', content_type: 'text', content_text: 'Need 3BHK in Saket' },
        { sender_type: 'bot', content_type: 'interactive', content_text: 'What is your budget?' },
        { sender_type: 'agent', content_type: 'text', content_text: 'Sharing\n options now' },
        { sender_type: 'customer', content_type: 'image', content_text: null },
      ],
      'Riya',
    )
    expect(out).toBe('Riya: Need 3BHK in Saket\nBot [interactive]: What is your budget?\nBusiness: Sharing options now')
  })
  it('falls back to "Customer" and sends one user turn', () => {
    expect(buildSummaryTranscript([{ sender_type: 'customer', content_type: 'text', content_text: 'hi' }])).toBe('Customer: hi')
    const msgs = buildSummaryMessages('Customer: hi')
    expect(msgs).toHaveLength(1)
    expect(msgs[0].role).toBe('user')
  })
})
