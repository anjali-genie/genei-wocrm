import { timingSafeEqual } from 'node:crypto'
import { NextResponse, after } from 'next/server'
import { supabaseAdmin } from '@/lib/flows/admin-client'
import {
  claimDueBroadcasts,
  deliverScheduledBroadcast,
} from '@/lib/whatsapp/broadcast-scheduler'

/**
 * Send scheduled broadcasts whose time has come (migration 065).
 *
 * Meant to be hit every minute by a scheduler (cron on the VPS) with
 * the shared secret in the `x-cron-secret` header, the same
 * `AUTOMATION_CRON_SECRET` the automation and flow crons use.
 *
 * Claims the due broadcasts synchronously (so overlapping ticks never
 * double-send) and answers straight away; the actual fan-out runs in
 * `after()` so a large campaign never times the scheduler's request out.
 */
export const maxDuration = 300

export async function GET(request: Request) {
  const expected = process.env.AUTOMATION_CRON_SECRET
  if (!expected) {
    return NextResponse.json({ error: 'cron not configured' }, { status: 503 })
  }
  const suppliedBuf = Buffer.from(request.headers.get('x-cron-secret') ?? '')
  const expectedBuf = Buffer.from(expected)
  if (
    suppliedBuf.length !== expectedBuf.length ||
    !timingSafeEqual(suppliedBuf, expectedBuf)
  ) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const admin = supabaseAdmin()
  let due
  try {
    due = await claimDueBroadcasts(admin)
  } catch (err) {
    console.error('[broadcast-cron]', err instanceof Error ? err.message : err)
    return NextResponse.json({ error: 'lookup failed' }, { status: 500 })
  }

  if (due.length > 0) {
    after(async () => {
      for (const broadcast of due) {
        await deliverScheduledBroadcast(admin, broadcast)
      }
    })
  }

  return NextResponse.json({ started: due.length })
}
