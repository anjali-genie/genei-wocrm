import { NextResponse, after } from 'next/server'
import { supabaseAdmin } from '@/lib/flows/admin-client'
import { readCappedBody } from '@/lib/whatsapp/webhook-body'
import {
  verifyInstagramWebhookSignature,
  verifyTokenMatches,
} from '@/lib/whatsapp/webhook-signature'
import {
  markEventFailed,
  markEventProcessed,
  markEventProcessing,
  recordWebhookEvent,
  type RecordedEvent,
} from '@/lib/whatsapp/webhook-event-store'
import { processInstagramWebhook } from '@/lib/instagram/inbound'

export const maxDuration = 60

/**
 * Meta's subscription handshake. The "Verify token" typed in the Meta
 * dashboard must equal INSTAGRAM_WEBHOOK_VERIFY_TOKEN.
 */
export async function GET(request: Request) {
  const url = new URL(request.url)
  const mode = url.searchParams.get('hub.mode')
  const challenge = url.searchParams.get('hub.challenge')
  const token = url.searchParams.get('hub.verify_token')
  const expected = process.env.INSTAGRAM_WEBHOOK_VERIFY_TOKEN

  if (!expected) {
    console.error('[instagram-webhook] INSTAGRAM_WEBHOOK_VERIFY_TOKEN is not set')
    return NextResponse.json({ error: 'Not configured' }, { status: 503 })
  }
  if (mode !== 'subscribe' || !challenge || !token || !verifyTokenMatches(expected, token)) {
    return NextResponse.json({ error: 'Verification failed' }, { status: 403 })
  }
  return new NextResponse(challenge, { status: 200, headers: { 'Content-Type': 'text/plain' } })
}

export async function POST(request: Request) {
  const rawBody = await readCappedBody(request)
  if (rawBody === null) {
    return NextResponse.json({ error: 'Payload too large' }, { status: 413 })
  }
  if (!verifyInstagramWebhookSignature(rawBody, request.headers.get('x-hub-signature-256'))) {
    console.warn('[instagram-webhook] rejected request with invalid signature')
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 })
  }

  let body: unknown
  try {
    body = JSON.parse(rawBody)
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  // Same save-first rule as WhatsApp (migration 063): the event is in the
  // database before Meta gets its 200, so a crash can't lose a DM.
  let recorded: RecordedEvent
  try {
    recorded = await recordWebhookEvent(supabaseAdmin(), rawBody, body, 'instagram')
  } catch (error) {
    console.error('[instagram-webhook] could not save event; asking Meta to retry:', error)
    return NextResponse.json({ error: 'Could not save event' }, { status: 500 })
  }
  if (recorded.kind === 'already-processed') {
    return NextResponse.json({ status: 'duplicate' }, { status: 200 })
  }
  const storedEvent = recorded.kind === 'stored' ? recorded : null

  after(async () => {
    if (storedEvent) await markEventProcessing(supabaseAdmin(), storedEvent)
    try {
      await processInstagramWebhook(supabaseAdmin(), body)
      if (storedEvent) await markEventProcessed(supabaseAdmin(), storedEvent.id)
    } catch (error) {
      console.error('[instagram-webhook] processing failed:', error)
      if (storedEvent) await markEventFailed(supabaseAdmin(), storedEvent.id, error)
    }
  })

  return NextResponse.json({ status: 'received' }, { status: 200 })
}
