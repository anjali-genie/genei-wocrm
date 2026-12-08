import { createHash } from 'crypto'
import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * "Save first" store for inbound webhook payloads (migration 063).
 *
 * The webhook writes every signed payload to `webhook_events` before it
 * answers Meta, so a crash between the 200 and the processing can no
 * longer lose a message. Processing then marks the row processed or
 * failed.
 */

export type RecordedEvent =
  /** Saved (new, or a retry of one not yet processed): process it. */
  | { kind: 'stored'; id: string; attempts: number }
  /** Meta resent a payload we already processed: ack, don't redo it. */
  | { kind: 'already-processed'; id: string }
  /**
   * The table doesn't exist (migration 063 not applied yet). The caller
   * falls back to the old process-without-saving behaviour, so shipping
   * this code before the migration changes nothing.
   */
  | { kind: 'store-unavailable' }

type DbError = { code?: string; message?: string } | null

/** SHA-256 hex of the exact bytes Meta signed. */
export function hashWebhookBody(rawBody: string): string {
  return createHash('sha256').update(rawBody).digest('hex')
}

function isMissingTable(error: DbError): boolean {
  // 42P01: Postgres "relation does not exist".
  // PGRST205: PostgREST "could not find the table in the schema cache".
  return error?.code === '42P01' || error?.code === 'PGRST205'
}

/**
 * Save a verified payload. Throws on any other database error: the
 * caller must then NOT answer 200, so Meta retries the delivery.
 */
export async function recordWebhookEvent(
  client: SupabaseClient,
  rawBody: string,
  payload: unknown,
  provider = 'whatsapp',
): Promise<RecordedEvent> {
  const payloadSha256 = hashWebhookBody(rawBody)

  const { data, error } = await client
    .from('webhook_events')
    .insert({ provider, payload, payload_sha256: payloadSha256 })
    .select('id, attempts')
    .single()

  if (!error && data) {
    return { kind: 'stored', id: data.id as string, attempts: (data.attempts as number) ?? 0 }
  }
  if (isMissingTable(error)) return { kind: 'store-unavailable' }

  // 23505: same bytes already saved — Meta is retrying a delivery.
  if (error?.code === '23505') {
    const { data: existing, error: lookupError } = await client
      .from('webhook_events')
      .select('id, status, attempts')
      .eq('provider', provider)
      .eq('payload_sha256', payloadSha256)
      .maybeSingle()
    if (lookupError || !existing) {
      throw new Error(
        `webhook_events duplicate lookup failed: ${lookupError?.message ?? 'row not found'}`,
      )
    }
    if (existing.status === 'processed') {
      return { kind: 'already-processed', id: existing.id as string }
    }
    return {
      kind: 'stored',
      id: existing.id as string,
      attempts: (existing.attempts as number) ?? 0,
    }
  }

  throw new Error(`webhook_events insert failed: ${error?.message ?? 'no row returned'}`)
}

/** Status updates never throw: a failed bookkeeping write is only logged. */
async function updateEvent(
  client: SupabaseClient,
  id: string,
  patch: Record<string, unknown>,
): Promise<void> {
  try {
    const { error } = await client.from('webhook_events').update(patch).eq('id', id)
    if (error) console.error('[webhook-events] status update failed:', id, error.message)
  } catch (err) {
    console.error('[webhook-events] status update threw:', id, err)
  }
}

export function markEventProcessing(
  client: SupabaseClient,
  event: { id: string; attempts: number },
): Promise<void> {
  return updateEvent(client, event.id, {
    status: 'processing',
    attempts: event.attempts + 1,
  })
}

export function markEventProcessed(client: SupabaseClient, id: string): Promise<void> {
  return updateEvent(client, id, {
    status: 'processed',
    processed_at: new Date().toISOString(),
    last_error: null,
  })
}

export function markEventFailed(
  client: SupabaseClient,
  id: string,
  error: unknown,
): Promise<void> {
  const message = error instanceof Error ? error.message : String(error)
  return updateEvent(client, id, {
    status: 'failed',
    // Keep the column readable; a stack trace belongs in the logs.
    last_error: message.slice(0, 2000),
  })
}
