// ============================================================
// Scheduled broadcasts (migration 065).
//
// The wizard saves a "send later" broadcast as status 'scheduled' with
// every recipient row already written ('pending', params frozen). This
// module is run every minute by GET /api/broadcasts/cron and sends the
// ones whose `scheduled_at` has passed.
//
// It reuses the server-side resume machinery (broadcast-resume.ts):
// same delivery lock, same plan builder, same `deliverBroadcast`
// fan-out — so opted-out contacts are skipped, phone variants are
// retried and counts stay trigger-owned exactly as for a resume.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'

import {
  BroadcastError,
  deliverBroadcast,
  finalizeBroadcastStatus,
} from '@/lib/whatsapp/broadcast-core'
import {
  claimBroadcastDelivery,
  planBroadcastResume,
  releaseBroadcastDelivery,
} from '@/lib/whatsapp/broadcast-resume'

/** Broadcasts started per scheduler tick; the rest wait a minute. */
export const SCHEDULER_BATCH = 5

/**
 * Passes per broadcast. Each pass delivers up to 1 000 recipients
 * (RESUME_MAX_PER_REQUEST); anything beyond this stays 'pending' and
 * the detail page offers Resume.
 */
const MAX_PASSES = 10

export interface DueBroadcast {
  id: string
  account_id: string
}

/**
 * Broadcasts due now, flipped 'scheduled' → 'sending'. The flip is one
 * conditional UPDATE per row, so two overlapping ticks can never both
 * take the same broadcast — a WhatsApp message cannot be recalled.
 */
export async function claimDueBroadcasts(
  db: SupabaseClient,
  now: Date = new Date(),
): Promise<DueBroadcast[]> {
  const { data, error } = await db
    .from('broadcasts')
    .select('id, account_id')
    .eq('status', 'scheduled')
    .lte('scheduled_at', now.toISOString())
    .order('scheduled_at', { ascending: true })
    .limit(SCHEDULER_BATCH)
  if (error) throw new Error(`scheduler lookup failed: ${error.message}`)

  const claimed: DueBroadcast[] = []
  for (const row of (data ?? []) as DueBroadcast[]) {
    const { data: flipped, error: flipError } = await db
      .from('broadcasts')
      .update({ status: 'sending', updated_at: now.toISOString() })
      .eq('id', row.id)
      .eq('status', 'scheduled')
      .select('id')
    if (flipError) {
      console.error('[broadcast-scheduler] claim failed:', row.id, flipError.message)
      continue
    }
    if (Array.isArray(flipped) && flipped.length > 0) claimed.push(row)
  }
  return claimed
}

/**
 * Deliver one claimed broadcast to all its pending recipients. Never
 * throws: a failure is logged and the broadcast settled, so one bad
 * campaign can't stop the others in the same tick.
 */
export async function deliverScheduledBroadcast(
  db: SupabaseClient,
  due: DueBroadcast,
): Promise<{ sent: number }> {
  let sent = 0
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    if (!(await claimBroadcastDelivery(db, due.account_id, due.id))) {
      // Someone else (a manual Resume) holds the lock and is sending it.
      console.warn('[broadcast-scheduler] delivery already running:', due.id)
      return { sent }
    }
    try {
      const { plan, remaining } = await planBroadcastResume(
        db,
        due.account_id,
        due.id,
        'pending',
      )
      await deliverBroadcast(db, plan)
      sent += plan.planned.length
      if (remaining === 0) return { sent }
    } catch (err) {
      if (!(err instanceof BroadcastError && err.code === 'nothing_to_resume')) {
        console.error(
          '[broadcast-scheduler] delivery failed:',
          due.id,
          err instanceof Error ? err.message : err,
        )
      }
      await finalizeBroadcastStatus(db, due.id).catch(() => {})
      return { sent }
    } finally {
      await releaseBroadcastDelivery(db, due.id)
    }
  }
  return { sent }
}

/** One scheduler tick: claim everything due, then deliver it in turn. */
export async function runScheduledBroadcasts(
  db: SupabaseClient,
  now: Date = new Date(),
): Promise<{ started: string[] }> {
  const due = await claimDueBroadcasts(db, now)
  for (const broadcast of due) {
    await deliverScheduledBroadcast(db, broadcast)
  }
  return { started: due.map((b) => b.id) }
}
