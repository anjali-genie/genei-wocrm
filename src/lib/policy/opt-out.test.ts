import { describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import {
  assertContactNotOptedOut,
  classifyOptOutKeyword,
  ContactOptedOutError,
  isContactOptedOut,
  listOptedOutPhoneDigits,
  phoneDigits,
  setContactOptOut,
} from './opt-out'

type Result = { data?: unknown; error?: { code?: string; message?: string } | null }

/** Chainable fake of the Supabase query builder that resolves to `result`. */
function fakeDb(result: Result) {
  const calls: { method: string; args: unknown[] }[] = []
  const builder: Record<string, unknown> = {}
  for (const m of ['from', 'select', 'eq', 'not', 'update', 'in']) {
    builder[m] = (...args: unknown[]) => {
      calls.push({ method: m, args })
      return builder
    }
  }
  builder.maybeSingle = () => Promise.resolve({ data: null, error: null, ...result })
  builder.then = (resolve: (v: unknown) => unknown) =>
    Promise.resolve({ data: null, error: null, ...result }).then(resolve)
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

describe('isContactOptedOut / assertContactNotOptedOut', () => {
  it('is true when opted_out_at is set', async () => {
    const { db, calls } = fakeDb({ data: { opted_out_at: '2026-12-01T00:00:00Z' } })
    await expect(isContactOptedOut(db, 'acc', 'c1')).resolves.toBe(true)
    // Scoped to the account, not just the contact id.
    expect(calls).toContainEqual({ method: 'eq', args: ['account_id', 'acc'] })
    await expect(assertContactNotOptedOut(db, 'acc', 'c1')).rejects.toBeInstanceOf(
      ContactOptedOutError,
    )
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
