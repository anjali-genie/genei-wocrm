import { describe, expect, it } from 'vitest'
import { buildChatLabels } from './chat-labels'

const NOW = Date.parse('2026-12-10T12:00:00Z')
const convs = [
  { id: 'c1', contact_id: 'p1' },
  { id: 'c2', contact_id: 'p2' },
  { id: 'c3', contact_id: 'p3' },
]

describe('buildChatLabels', () => {
  it('marks Campaign for a broadcast sent in the last 7 days', () => {
    const m = buildChatLabels(
      convs,
      [
        { contact_id: 'p1', status: 'delivered', sent_at: '2026-12-09T10:00:00Z' },
        { contact_id: 'p2', status: 'sent', sent_at: '2026-11-20T10:00:00Z' },
        { contact_id: 'p3', status: 'failed', sent_at: '2026-12-10T10:00:00Z' },
      ],
      [],
      NOW,
    )
    expect(m.get('c1')).toEqual({ campaign: true, bot: false })
    expect(m.has('c2')).toBe(false)
    expect(m.has('c3')).toBe(false)
  })
  it('marks Bot while a flow run is active', () => {
    const m = buildChatLabels(
      convs,
      [],
      [
        { conversation_id: 'c2', status: 'active' },
        { conversation_id: 'c3', status: 'handed_off' },
      ],
      NOW,
    )
    expect(m.get('c2')).toEqual({ campaign: false, bot: true })
    expect(m.has('c3')).toBe(false)
  })
})
