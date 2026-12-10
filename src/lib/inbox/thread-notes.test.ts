import { describe, expect, it } from 'vitest'
import { mergeNotesIntoThread, type ThreadNote } from './thread-notes'

const msg = (id: string, at: string) => ({ id, created_at: at })
const note = (id: string, at: string): ThreadNote => ({ id, note_text: id, user_id: 'u', created_at: at })

describe('mergeNotesIntoThread', () => {
  it('puts notes between messages by time', () => {
    const out = mergeNotesIntoThread(
      [msg('m1', '2026-12-10T10:00:00Z'), msg('m2', '2026-12-10T10:10:00Z')],
      [note('n1', '2026-12-10T10:05:00Z')],
      false,
    )
    expect(out.map((i) => (i.kind === 'message' ? i.message.id : i.note.id))).toEqual(['m1', 'n1', 'm2'])
  })
  it('hides notes older than the loaded messages while older pages exist', () => {
    const messages = [msg('m1', '2026-12-10T10:00:00Z')]
    const notes = [note('old', '2026-12-09T10:00:00Z'), note('new', '2026-12-10T11:00:00Z')]
    expect(mergeNotesIntoThread(messages, notes, true).filter((i) => i.kind === 'note')).toHaveLength(1)
    expect(mergeNotesIntoThread(messages, notes, false).filter((i) => i.kind === 'note')).toHaveLength(2)
  })
  it('keeps a message first when times are equal', () => {
    const out = mergeNotesIntoThread([msg('m', '2026-12-10T10:00:00Z')], [note('n', '2026-12-10T10:00:00Z')], false)
    expect(out[0].kind).toBe('message')
  })
})
