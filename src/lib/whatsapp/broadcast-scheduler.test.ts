import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'

const claimBroadcastDelivery = vi.fn(async () => true)
const releaseBroadcastDelivery = vi.fn(async () => {})
const planBroadcastResume = vi.fn()
vi.mock('@/lib/whatsapp/broadcast-resume', () => ({
  claimBroadcastDelivery: (...a: unknown[]) => claimBroadcastDelivery(...(a as [])),
  releaseBroadcastDelivery: (...a: unknown[]) => releaseBroadcastDelivery(...(a as [])),
  planBroadcastResume: (...a: unknown[]) => planBroadcastResume(...(a as [])),
}))

const deliverBroadcast = vi.fn(async () => {})
const finalizeBroadcastStatus = vi.fn(async () => {})
vi.mock('@/lib/whatsapp/broadcast-core', async () => {
  class BroadcastError extends Error {
    constructor(readonly code: string, message: string, readonly status: number) {
      super(message)
    }
  }
  return {
    BroadcastError,
    deliverBroadcast: (...a: unknown[]) => deliverBroadcast(...(a as [])),
    finalizeBroadcastStatus: (...a: unknown[]) => finalizeBroadcastStatus(...(a as [])),
  }
})

import { claimDueBroadcasts, deliverScheduledBroadcast } from './broadcast-scheduler'
import { BroadcastError } from '@/lib/whatsapp/broadcast-core'

/**
 * Fake db for claimDueBroadcasts: the SELECT returns `due`; each
 * conditional UPDATE succeeds only for ids in `winnable` (anything else
 * was already taken by an overlapping tick).
 */
function fakeDb(due: { id: string; account_id: string }[], winnable: string[]) {
  const filters: { col: string; val: unknown }[][] = []
  const db = {
    from() {
      let isUpdate = false
      let id: string | null = null
      const f: { col: string; val: unknown }[] = []
      filters.push(f)
      const b: Record<string, unknown> = {
        select: () => b,
        lte: (col: string, val: unknown) => (f.push({ col, val }), b),
        order: () => b,
        limit: () => b,
        update: () => ((isUpdate = true), b),
        eq: (col: string, val: unknown) => {
          f.push({ col, val })
          if (col === 'id') id = val as string
          return b
        },
        then: (resolve: (r: unknown) => unknown) =>
          resolve(
            isUpdate
              ? { data: id && winnable.includes(id) ? [{ id }] : [], error: null }
              : { data: due, error: null },
          ),
      }
      return b
    },
  } as unknown as SupabaseClient
  return { db, filters }
}

describe('claimDueBroadcasts', () => {
  it('only takes broadcasts that are scheduled and due', async () => {
    const now = new Date('2026-12-10T04:30:00Z')
    const { db, filters } = fakeDb([], [])
    await claimDueBroadcasts(db, now)
    expect(filters[0]).toContainEqual({ col: 'status', val: 'scheduled' })
    expect(filters[0]).toContainEqual({ col: 'scheduled_at', val: now.toISOString() })
  })

  it('skips a broadcast another tick already flipped to sending', async () => {
    const { db, filters } = fakeDb(
      [
        { id: 'b1', account_id: 'a' },
        { id: 'b2', account_id: 'a' },
      ],
      ['b2'],
    )
    const claimed = await claimDueBroadcasts(db)
    expect(claimed.map((b) => b.id)).toEqual(['b2'])
    // The flip is conditional on the row still being 'scheduled'.
    expect(filters[1]).toContainEqual({ col: 'status', val: 'scheduled' })
  })
})

describe('deliverScheduledBroadcast', () => {
  const db = {} as SupabaseClient
  const due = { id: 'b1', account_id: 'acc' }
  const plan = (n: number) => ({ planned: Array.from({ length: n }, () => ({})) })

  beforeEach(() => {
    vi.clearAllMocks()
    claimBroadcastDelivery.mockResolvedValue(true)
  })

  it('sends every pending recipient, pass after pass, then releases the lock', async () => {
    planBroadcastResume
      .mockResolvedValueOnce({ plan: plan(1000), remaining: 200 })
      .mockResolvedValueOnce({ plan: plan(200), remaining: 0 })
    const { sent } = await deliverScheduledBroadcast(db, due)
    expect(sent).toBe(1200)
    expect(deliverBroadcast).toHaveBeenCalledTimes(2)
    expect(releaseBroadcastDelivery).toHaveBeenCalledTimes(2)
    expect(planBroadcastResume).toHaveBeenCalledWith(db, 'acc', 'b1', 'pending')
  })

  it('does nothing when a manual Resume already holds the lock', async () => {
    claimBroadcastDelivery.mockResolvedValue(false)
    await deliverScheduledBroadcast(db, due)
    expect(planBroadcastResume).not.toHaveBeenCalled()
    expect(deliverBroadcast).not.toHaveBeenCalled()
  })

  it('settles the broadcast and never throws when planning fails', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    planBroadcastResume.mockRejectedValue(
      new BroadcastError('whatsapp_not_configured', 'nope', 400),
    )
    await expect(deliverScheduledBroadcast(db, due)).resolves.toEqual({ sent: 0 })
    expect(finalizeBroadcastStatus).toHaveBeenCalledWith(db, 'b1')
    expect(releaseBroadcastDelivery).toHaveBeenCalled()
    spy.mockRestore()
  })
})
