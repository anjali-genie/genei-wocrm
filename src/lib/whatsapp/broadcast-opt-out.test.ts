import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';

const sendTemplateMessage = vi.fn(async () => ({ messageId: 'wamid.OK' }));
vi.mock('@/lib/whatsapp/meta-api', () => ({
  sendTemplateMessage: (...args: unknown[]) => sendTemplateMessage(...(args as [])),
}));
vi.mock('@/lib/whatsapp/encryption', () => ({ decrypt: () => 'token' }));
vi.mock('@/lib/api/v1/contacts', () => ({ findOrCreateContact: vi.fn() }));

import { deliverBroadcast, type BroadcastPlan } from './broadcast-core';
import { OPTED_OUT_RECIPIENT_ERROR } from '@/lib/policy/opt-out';

/**
 * Fake db: `contacts` returns the opted-out phones; every
 * `broadcast_recipients` update is recorded by row id; count queries
 * (finalizeBroadcastStatus) resolve to zero.
 */
function fakeDb(optedOutPhones: string[]) {
  const recipientUpdates = new Map<string, Record<string, unknown>>();
  const db = {
    from(table: string) {
      let pendingUpdate: Record<string, unknown> | null = null;
      const b: Record<string, unknown> = {
        select: () => b,
        not: () => b,
        update: (row: Record<string, unknown>) => {
          pendingUpdate = row;
          return b;
        },
        eq: (col: string, val: unknown) => {
          if (table === 'broadcast_recipients' && pendingUpdate && col === 'id') {
            recipientUpdates.set(val as string, pendingUpdate);
          }
          return b;
        },
        then: (resolve: (r: unknown) => unknown) =>
          resolve(
            table === 'contacts'
              ? { data: optedOutPhones.map((phone) => ({ phone })), error: null }
              : { data: null, count: 0, error: null },
          ),
      };
      return b;
    },
  } as unknown as SupabaseClient;
  return { db, recipientUpdates };
}

function plan(): BroadcastPlan {
  return {
    broadcastId: 'b-1',
    accountId: 'acc-1',
    templateName: 'promo',
    templateLanguage: 'en',
    phoneNumberId: 'pn-1',
    accessToken: 'token',
    templateRow: null,
    planned: [
      { recipientRowId: 'r-stop', phone: '919876543210', params: [] },
      { recipientRowId: 'r-ok', phone: '919999999999', params: [] },
    ],
    rejected: 0,
  };
}

describe('deliverBroadcast opt-out gate', () => {
  beforeEach(() => sendTemplateMessage.mockClear());

  it('skips contacts who replied STOP and still sends to everyone else', async () => {
    const { db, recipientUpdates } = fakeDb(['+91 98765 43210']);
    await deliverBroadcast(db, plan());

    expect(sendTemplateMessage).toHaveBeenCalledTimes(1);
    expect(sendTemplateMessage.mock.calls[0]).toEqual([
      expect.objectContaining({ to: '919999999999' }),
    ]);
    expect(recipientUpdates.get('r-stop')).toEqual({
      status: 'failed',
      error_message: OPTED_OUT_RECIPIENT_ERROR,
    });
    expect(recipientUpdates.get('r-ok')?.status).toBe('sent');
  });

  it('sends to everyone when nobody opted out', async () => {
    const { db } = fakeDb([]);
    await deliverBroadcast(db, plan());
    expect(sendTemplateMessage).toHaveBeenCalledTimes(2);
  });
});
