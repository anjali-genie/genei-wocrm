import { describe, expect, it } from 'vitest'
import { collectIgEvents, parseIgMessagingEvent } from './inbound'
import { toInstagramOutbound } from './send'
import { needsTokenRefresh } from './config'

const BIZ = '17841400000000001'
const CUSTOMER = '5550001112223334'

describe('collectIgEvents', () => {
  it('reads messaging[] and the dashboard test shape changes[]', () => {
    const body = {
      object: 'instagram',
      entry: [
        { id: BIZ, messaging: [{ sender: { id: CUSTOMER } }] },
        { id: BIZ, changes: [{ field: 'messages', value: { sender: { id: 'x' } } }, { field: 'comments', value: {} }] },
      ],
    }
    const out = collectIgEvents(body)
    expect(out).toHaveLength(2)
    expect(out.every((e) => e.businessId === BIZ)).toBe(true)
  })

  it('ignores non-instagram payloads', () => {
    expect(collectIgEvents({ object: 'whatsapp_business_account', entry: [] })).toEqual([])
    expect(collectIgEvents(null)).toEqual([])
  })
})

describe('parseIgMessagingEvent', () => {
  const base = { sender: { id: CUSTOMER }, recipient: { id: BIZ }, timestamp: 1765350000000 }

  it('customer text DM', () => {
    const p = parseIgMessagingEvent({ ...base, message: { mid: 'm1', text: 'Hi, 3BHK in Saket?' } }, BIZ)
    expect(p).toMatchObject({
      mid: 'm1',
      fromBusiness: false,
      customerId: CUSTOMER,
      contentType: 'text',
      text: 'Hi, 3BHK in Saket?',
      createdAt: new Date(1765350000000).toISOString(),
    })
  })

  it('echo of our own DM keeps the customer as the other side', () => {
    const p = parseIgMessagingEvent(
      { sender: { id: BIZ }, recipient: { id: CUSTOMER }, timestamp: 1, message: { mid: 'm2', text: 'ok', is_echo: true } },
      BIZ,
    )
    expect(p).toMatchObject({ fromBusiness: true, customerId: CUSTOMER })
  })

  it('image attachment becomes an image message', () => {
    const p = parseIgMessagingEvent(
      { ...base, message: { mid: 'm3', attachments: [{ type: 'image', payload: { url: 'https://cdn/x.jpg' } }] } },
      BIZ,
    )
    expect(p).toMatchObject({ contentType: 'image', mediaUrl: 'https://cdn/x.jpg', text: null, preview: '[image]' })
  })

  it('shared reel becomes text with the link', () => {
    const p = parseIgMessagingEvent(
      { ...base, message: { mid: 'm4', attachments: [{ type: 'ig_reel', payload: { url: 'https://ig/reel' } }] } },
      BIZ,
    )
    expect(p).toMatchObject({ contentType: 'text', text: '[ig reel] https://ig/reel' })
  })

  it('skips deleted, empty and malformed events', () => {
    expect(parseIgMessagingEvent({ ...base, message: { mid: 'm5', is_deleted: true } }, BIZ)).toBeNull()
    expect(parseIgMessagingEvent({ ...base, message: { mid: 'm6' } }, BIZ)).toBeNull()
    expect(parseIgMessagingEvent({ ...base, message: { text: 'no mid' } }, BIZ)).toBeNull()
    expect(parseIgMessagingEvent({ recipient: { id: BIZ }, message: { mid: 'm7', text: 'x' } }, BIZ)).toBeNull()
  })

  it('accepts timestamps in seconds', () => {
    const p = parseIgMessagingEvent({ ...base, timestamp: 1765350000, message: { mid: 'm8', text: 'x' } }, BIZ)
    expect(p?.createdAt).toBe(new Date(1765350000000).toISOString())
  })
})

describe('toInstagramOutbound', () => {
  it('text', () => {
    expect(toInstagramOutbound('text', '  hello ')).toEqual({ kind: 'text', text: 'hello' })
  })
  it('rejects empty and over-long text', () => {
    expect(toInstagramOutbound('text', '   ')).toHaveProperty('error')
    expect(toInstagramOutbound('text', 'a'.repeat(1001))).toHaveProperty('error')
  })
  it('media maps document → file', () => {
    expect(toInstagramOutbound('document', null, 'https://x/a.pdf')).toEqual({ kind: 'file', url: 'https://x/a.pdf' })
    expect(toInstagramOutbound('image', null, 'https://x/a.jpg')).toEqual({ kind: 'image', url: 'https://x/a.jpg' })
  })
  it('rejects WhatsApp-only kinds', () => {
    expect(toInstagramOutbound('template')).toHaveProperty('error')
    expect(toInstagramOutbound('interactive')).toHaveProperty('error')
  })
})

describe('needsTokenRefresh', () => {
  const now = Date.parse('2026-12-10T00:00:00Z')
  it('only inside the last 10 days, never after expiry', () => {
    expect(needsTokenRefresh(null, now)).toBe(false)
    expect(needsTokenRefresh('2027-01-30T00:00:00Z', now)).toBe(false)
    expect(needsTokenRefresh('2026-12-15T00:00:00Z', now)).toBe(true)
    expect(needsTokenRefresh('2026-12-01T00:00:00Z', now)).toBe(false)
  })
})
