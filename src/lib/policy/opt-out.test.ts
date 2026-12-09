import { describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import {
  assertOptOutAllowsSend,
  classifyOptOutKeyword,
  ContactOptedOutError,
  isContactOptedOut,
  listOptedOutPhoneDigits,
  optOutAllowsSend,
  phoneDigits,
  setContactOptOut,
} from './opt-out'

type Result = { data?: unknown; error?: { code?: string; message?: string } | null }

/**
 * Chainable fake of the Supabase query builder. Resolves to `result`,
 * or — given an array — to the next entry on each query.
 */
function fakeDb(result: Result | Result[]) {
  const queue = Array.isArray(result) ? [...result] : null
  const next = () => (queue ? (queue.shift() ?? {}) : result)
  const calls: { method: string; args: unknown[] }[] = []
  const builder: Record<string, unknown> = {}
  for (const m of ['from', 'select', 'eq', 'not', 'update', 'in', 'order', 'limit']) {
    builder[m] = (...args: unknown[]) => {
      calls.push({ method: m, args })
      return builder
    }
  }
  builder.maybeSingle = () => Promise.resolve({ data: null, error: null, ...next() })
  builder.then = (resolve: (v: unknown) => unknown) =>
    Promise.resolve({ data: null, error: null, ...next() }).then(resolve)
  return { db: builder as unknown as SupabaseClient, calls }
}

describe('classifyOptOutKeyword', () => {
  it.each(['STOP', 'stop', ' Stop. ', 'stop!', 'Unsubscribe', 'opt out', 'STOP ALL', 'opt-out'])(
    'treats %j as stop',
    (text) => expect(classifyOptOutKeyword(text)).toBe('stop'),
  )
  it.each(['START', 'start', 'Subscribe', 'opt in', 'UNSTOP'])('treats %j as start', (text) =>
    expect(classifyOptOutKeyword(text)).toBe('start'),
  )
  it.each(["please don't stop", 'stop sending me the brochure', 'hello', '', null, undefined])(
    'ignores %j',
    (text) => expect(classifyOptOutKeyword(text)).toBeNull(),
  )
})

describe('optOutAllowsSend', () => {
  const now = new Date('2026-12-09T12:00:00Z').getTime()
  const stop = '2026-12-09T10:00:00Z'
  it('allows anyone who never opted out', () =>
    expect(optOutAllowsSend(null, null, now)).toBe(true))
  it('blocks when the customer has not written since STOP', () => {
    expect(optOutAllowsSend(stop, '2026-12-09T09:59:00Z', now)).toBe(false)
    expect(optOutAllowsSend(stop, null, now)).toBe(false)
  })
  it('allows a reply when the customer wrote again after STOP, within 24h', () =>
    expect(optOutAllowsSend(stop, '2026-12-09T11:00:00Z', now)).toBe(true))
  it('blocks again once that message is 24h old', () =>
    expect(
      optOutAllowsSend(stop, '2026-12-09T11:00:00Z', now + 24 * 60 * 60 * 1000),
    ).toBe(false))
})

describe('isContactOptedOut / assertOptOutAllowsSend', () => {
  it('is true when opted_out_at is set', async () => {
    const { db, calls } = fakeDb({ data: { opted_out_at: '2026-12-01T00:00:00Z' } })
    await expect(isContactOptedOut(db, 'acc', 'c1')).resolves.toBe(true)
    // Scoped to the account, not just the contact id.
    expect(calls).toContainEqual({ method: 'eq', args: ['account_id', 'acc'] })
  })

  it('refuses an opted-out contact who has not written since', async () => {
    const { db } = fakeDb([
      { data: { opted_out_at: '2026-12-01T00:00:00Z' } },
      { data: { last_inbound_at: '2026-11-30T00:00:00Z' } },
    ])
    await expect(assertOptOutAllowsSend(db, 'acc', 'c1')).rejects.toBeInstanceOf(
      ContactOptedOutError,
    )
  })

  it('allows an opted-out contact who just wrote to us', async () => {
    const { db } = fakeDb([
      { data: { opted_out_at: new Date(Date.now() - 60_000).toISOString() } },
      { data: { last_inbound_at: new Date().toISOString() } },
    ])
    await expect(assertOptOutAllowsSend(db, 'acc', 'c1')).resolves.toBeUndefined()
  })

  it('allows a contact who never opted out without a second query', async () => {
    const { db, calls } = fakeDb([{ data: { opted_out_at: null } }])
    await expect(assertOptOutAllowsSend(db, 'acc', 'c1')).resolves.toBeUndefined()
    expect(calls.filter((c) => c.method === 'from')).toHaveLength(1)
  })

  it('fails closed when the conversation lookup errors', async () => {
    const { db } = fakeDb([
      { data: { opted_out_at: '2026-12-01T00:00:00Z' } },
      { error: { code: '500', message: 'boom' } },
    ])
    await expect(assertOptOutAllowsSend(db, 'acc', 'c1')).rejects.toThrow(/opt-out check failed/)
  })

  it('is false when not opted out or the contact is unknown', async () => {
    await expect(isContactOptedOut(fakeDb({ data: { opted_out_at: null } }).db, 'a', 'c')).resolves.toBe(false)
    await expect(isContactOptedOut(fakeDb({ data: null }).db, 'a', 'c')).resolves.toBe(false)
  })

  it('treats a missing column (migration not applied yet) as not opted out', async () => {
    const { db } = fakeDb({ error: { code: '42703', message: 'column does not exist' } })
    await expect(isContactOptedOut(db, 'a', 'c')).resolves.toBe(false)
  })

  it('fails closed on any other database error', async () => {
    const { db } = fakeDb({ error: { code: '500', message: 'boom' } })
    await expect(isContactOptedOut(db, 'a', 'c')).rejects.toThrow(/opt-out check failed/)
  })
})

describe('setContactOptOut', () => {
  it('stamps the time and source on STOP', async () => {
    const { db, calls } = fakeDb({})
    await setContactOptOut(db, 'acc', 'c1', true, 'keyword')
    const update = calls.find((c) => c.method === 'update')!.args[0] as Record<string, unknown>
    expect(update.opted_out_source).toBe('keyword')
    expect(typeof update.opted_out_at).toBe('string')
  })

  it('clears both fields on START', async () => {
    const { db, calls } = fakeDb({})
    await setContactOptOut(db, 'acc', 'c1', false, 'keyword')
    expect(calls.find((c) => c.method === 'update')!.args[0]).toEqual({
      opted_out_at: null,
      opted_out_source: null,
    })
  })

  it('never throws, even when the write fails', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { db } = fakeDb({ error: { code: '500', message: 'boom' } })
    await expect(setContactOptOut(db, 'a', 'c', true, 'manual')).resolves.toBeUndefined()
    spy.mockRestore()
  })
})

describe('listOptedOutPhoneDigits', () => {
  it('returns digit-only phones of opted-out contacts', async () => {
    const { db } = fakeDb({ data: [{ phone: '+91 98765-43210' }, { phone: null }, { phone: '' }] })
    const set = await listOptedOutPhoneDigits(db, 'acc')
    expect([...set]).toEqual(['919876543210'])
    expect(set.has(phoneDigits('919876543210'))).toBe(true)
  })

  it('returns an empty set before the migration is applied', async () => {
    const { db } = fakeDb({ error: { code: 'PGRST204', message: 'unknown column' } })
    await expect(listOptedOutPhoneDigits(db, 'acc')).resolves.toEqual(new Set())
  })

  it('fails closed on other errors', async () => {
    const { db } = fakeDb({ error: { code: '500', message: 'boom' } })
    await expect(listOptedOutPhoneDigits(db, 'acc')).rejects.toThrow()
  })
})
