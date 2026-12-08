import { describe, it, expect, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import {
  hashWebhookBody,
  markEventFailed,
  markEventProcessed,
  markEventProcessing,
  recordWebhookEvent,
} from './webhook-event-store'

type Result = { data: unknown; error: { code?: string; message?: string } | null }

/** Minimal stand-in for the supabase-js query builder calls the store makes. */
function fakeClient(opts: {
  insert?: Result
  lookup?: Result
  update?: Result
}) {
  const inserts: Record<string, unknown>[] = []
  const updates: { patch: Record<string, unknown>; id: unknown }[] = []
  const lookups: [string, unknown][][] = []
  const client = {
    from: (table: string) => {
      expect(table).toBe('webhook_events')
      return {
        insert: (row: Record<string, unknown>) => {
          inserts.push(row)
          return {
            select: () => ({
              single: () => Promise.resolve(opts.insert ?? { data: null, error: null }),
            }),
          }
        },
        select: () => {
          const filters: [string, unknown][] = []
          lookups.push(filters)
          const chain = {
            eq: (col: string, val: unknown) => {
              filters.push([col, val])
              return chain
            },
            maybeSingle: () => Promise.resolve(opts.lookup ?? { data: null, error: null }),
          }
          return chain
        },
        update: (patch: Record<string, unknown>) => ({
          eq: (_col: string, id: unknown) => {
            updates.push({ patch, id })
            return Promise.resolve(opts.update ?? { data: null, error: null })
          },
        }),
      }
    },
  } as unknown as SupabaseClient
  return { client, inserts, updates, lookups }
}

const RAW = '{"entry":[]}'

describe('recordWebhookEvent', () => {
  it('saves the payload with the hash of the exact signed bytes', async () => {
    const { client, inserts } = fakeClient({
      insert: { data: { id: 'evt-1', attempts: 0 }, error: null },
    })

    const result = await recordWebhookEvent(client, RAW, { entry: [] })

    expect(result).toEqual({ kind: 'stored', id: 'evt-1', attempts: 0 })
    expect(inserts).toEqual([
      { provider: 'whatsapp', payload: { entry: [] }, payload_sha256: hashWebhookBody(RAW) },
    ])
  })

  it('reports an already-processed retry so it is not handled twice', async () => {
    const { client, lookups } = fakeClient({
      insert: { data: null, error: { code: '23505', message: 'duplicate key' } },
      lookup: { data: { id: 'evt-1', status: 'processed', attempts: 1 }, error: null },
    })

    const result = await recordWebhookEvent(client, RAW, { entry: [] })

    expect(result).toEqual({ kind: 'already-processed', id: 'evt-1' })
    expect(lookups[0]).toEqual([
      ['provider', 'whatsapp'],
      ['payload_sha256', hashWebhookBody(RAW)],
    ])
  })

  it('hands back an unfinished retry so it gets processed again', async () => {
    const { client } = fakeClient({
      insert: { data: null, error: { code: '23505' } },
      lookup: { data: { id: 'evt-1', status: 'failed', attempts: 2 }, error: null },
    })

    const result = await recordWebhookEvent(client, RAW, {})

    expect(result).toEqual({ kind: 'stored', id: 'evt-1', attempts: 2 })
  })

  it.each(['42P01', 'PGRST205'])(
    'reports the store as unavailable when the table is missing (%s)',
    async (code) => {
      const { client } = fakeClient({ insert: { data: null, error: { code } } })

      await expect(recordWebhookEvent(client, RAW, {})).resolves.toEqual({
        kind: 'store-unavailable',
      })
    },
  )

  it('throws on any other database error so the webhook does not ack', async () => {
    const { client } = fakeClient({
      insert: { data: null, error: { code: '08006', message: 'connection failure' } },
    })

    await expect(recordWebhookEvent(client, RAW, {})).rejects.toThrow('connection failure')
  })
})

describe('event status updates', () => {
  it('counts the attempt when processing starts', async () => {
    const { client, updates } = fakeClient({})

    await markEventProcessing(client, { id: 'evt-1', attempts: 2 })

    expect(updates).toEqual([{ id: 'evt-1', patch: { status: 'processing', attempts: 3 } }])
  })

  it('stamps processed_at and clears the error when done', async () => {
    const { client, updates } = fakeClient({})

    await markEventProcessed(client, 'evt-1')

    expect(updates[0].patch).toMatchObject({ status: 'processed', last_error: null })
    expect(typeof updates[0].patch.processed_at).toBe('string')
  })

  it('records the error message on failure, capped in length', async () => {
    const { client, updates } = fakeClient({})

    await markEventFailed(client, 'evt-1', new Error('x'.repeat(5000)))

    expect(updates[0].patch.status).toBe('failed')
    expect((updates[0].patch.last_error as string).length).toBe(2000)
  })

  it('never throws when the bookkeeping write fails', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { client } = fakeClient({ update: { data: null, error: { message: 'boom' } } })

    await expect(markEventProcessed(client, 'evt-1')).resolves.toBeUndefined()
    expect(spy).toHaveBeenCalled()
    spy.mockRestore()
  })
})
