/**
 * Private team notes shown inside a chat (WATI's "Reply / Note" switch).
 *
 * They are stored as ordinary contact notes (`contact_notes`), so they
 * also appear in the contact panel and need no extra table. In the
 * thread they sit between the messages by time; the customer never
 * receives them.
 */

export interface ThreadNote {
  id: string
  note_text: string
  user_id: string | null
  created_at: string
}

export type ThreadItem<M extends { created_at: string }> =
  | { kind: 'message'; created_at: string; message: M }
  | { kind: 'note'; created_at: string; note: ThreadNote }

/**
 * Messages + notes in time order. When older messages are still unloaded,
 * notes from before the oldest loaded message are left out so they don't
 * pile up at the top out of context.
 */
export function mergeNotesIntoThread<M extends { created_at: string }>(
  messages: M[],
  notes: ThreadNote[],
  hasOlderMessages: boolean,
): ThreadItem<M>[] {
  const oldest = messages[0]?.created_at
  const visibleNotes =
    hasOlderMessages && oldest
      ? notes.filter((n) => toTime(n.created_at) >= toTime(oldest))
      : notes
  const items: ThreadItem<M>[] = [
    ...messages.map((m) => ({ kind: 'message' as const, created_at: m.created_at, message: m })),
    ...visibleNotes.map((n) => ({ kind: 'note' as const, created_at: n.created_at, note: n })),
  ]
  // Stable: equal times keep messages before notes.
  return items
    .map((item, i) => ({ item, i }))
    .sort((a, b) => toTime(a.item.created_at) - toTime(b.item.created_at) || a.i - b.i)
    .map(({ item }) => item)
}

function toTime(iso: string): number {
  const t = new Date(iso).getTime()
  return Number.isNaN(t) ? 0 : t
}
