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

// ---------------------------------------------------------------
// Migration 067 features
// ---------------------------------------------------------------
import { collectIgItems, fillReplyText, matchCommentRule, type AutoReplyRule } from './inbound'
import { buttonsToQuickReplies, instagramRecipient, listToQuickReplies } from './bot-send'
import { toIgMessageBody } from './api'
import { cleanRule } from './rules'

describe('new Instagram events', () => {
  const base = { sender: { id: CUSTOMER }, recipient: { id: BIZ }, timestamp: 1765350000000 }

  it('quick-reply tap carries the button id', () => {
    const p = parseIgMessagingEvent({ ...base, message: { mid: 'q1', text: 'Buy', quick_reply: { payload: 'buy' } } }, BIZ)
    expect(p).toMatchObject({ type: 'message', replyId: 'buy', botText: 'Buy' })
  })

  it('ice-breaker tap is a postback with the question as text', () => {
    const p = parseIgMessagingEvent({ ...base, postback: { mid: 'p1', title: 'Price of 3BHK?', payload: 'ice_0' } }, BIZ)
    expect(p).toMatchObject({ type: 'postback', mid: 'p1', text: 'Price of 3BHK?', replyId: 'ice_0' })
  })

  it('story mention and story reply are recognised', () => {
    const mention = parseIgMessagingEvent(
      { ...base, message: { mid: 's1', attachments: [{ type: 'story_mention', payload: { url: 'https://cdn/story' } }] } },
      BIZ,
    )
    expect(mention).toMatchObject({ story: 'mention', botText: '' })
    expect(mention?.text).toContain('Mentioned you in their story')
    const reply = parseIgMessagingEvent(
      { ...base, message: { mid: 's2', text: 'Nice flat!', reply_to: { story: { url: 'https://cdn/s', id: '9' } } } },
      BIZ,
    )
    expect(reply).toMatchObject({ story: 'reply', botText: 'Nice flat!', text: '↩️ Replied to your story: Nice flat!' })
  })

  it('ad referral is kept, with or without a message', () => {
    const referral = { source: 'ADS', type: 'OPEN_THREAD', ad_id: '123', ads_context_data: { ad_title: 'Saket 3BHK' } }
    const onlyRef = parseIgMessagingEvent({ ...base, referral }, BIZ)
    expect(onlyRef).toMatchObject({ type: 'referral', mid: null, referral: { ad_id: '123', ad_title: 'Saket 3BHK' } })
    const withMsg = parseIgMessagingEvent({ ...base, message: { mid: 'r1', text: 'Hi', referral } }, BIZ)
    expect(withMsg?.referral?.ad_title).toBe('Saket 3BHK')
  })

  it('collects comment changes', () => {
    const items = collectIgItems({
      object: 'instagram',
      entry: [{ id: BIZ, changes: [{ field: 'comments', value: { id: 'c1', text: 'price?', from: { id: CUSTOMER } } }] }],
    })
    expect(items).toEqual([{ businessId: BIZ, kind: 'comment', comment: { id: 'c1', text: 'price?', from: { id: CUSTOMER } } }])
  })
})

describe('matchCommentRule', () => {
  const rule = (over: Partial<AutoReplyRule>): AutoReplyRule => ({
    id: Math.random().toString(36),
    kind: 'comment',
    keywords: [],
    media_id: null,
    dm_text: 'x',
    public_reply_text: null,
    enabled: true,
    ...over,
  })
  const catchAll = rule({ id: 'all' })
  const keyword = rule({ id: 'kw', keywords: ['Price', 'details'] })
  const post = rule({ id: 'post', media_id: 'M1' })
  const off = rule({ id: 'off', keywords: ['price'], media_id: 'M1', enabled: false })

  it('most specific rule wins', () => {
    const rules = [catchAll, keyword, post, off]
    expect(matchCommentRule(rules, { text: 'what is the PRICE', mediaId: 'M2' })?.id).toBe('kw')
    expect(matchCommentRule(rules, { text: 'wow', mediaId: 'M1' })?.id).toBe('post')
    expect(matchCommentRule(rules, { text: 'wow', mediaId: 'M2' })?.id).toBe('all')
  })
  it('no match without a catch-all', () => {
    expect(matchCommentRule([keyword], { text: 'nice', mediaId: null })).toBeNull()
  })
})

describe('fillReplyText', () => {
  it('fills name and username', () => {
    expect(fillReplyText('Hi {name}, {username}', { name: 'Riya', username: 'riya.k' })).toBe('Hi Riya, @riya.k')
    expect(fillReplyText('Hi {name}', {})).toBe('Hi there')
    expect(fillReplyText('Hi {first_name}!', { name: 'Priya Sharma' })).toBe('Hi Priya!')
    expect(fillReplyText('Hi {first_name}!', { username: 'priya.s' })).toBe('Hi priya.s!')
  })
})

describe('bots on Instagram', () => {
  it('only Instagram-only contacts go to Instagram', () => {
    expect(instagramRecipient({ phone: '', ig_user_id: 'ig1' })).toBe('ig1')
    expect(instagramRecipient({ phone: '9198', ig_user_id: 'ig1' })).toBeNull()
    expect(instagramRecipient({ phone: '9198' })).toBeNull()
  })
  it('buttons become quick replies with the button id as payload', () => {
    const out = buttonsToQuickReplies({
      bodyText: 'How can we help?',
      headerText: 'Genie',
      footerText: 'Tap below',
      buttons: [{ id: 'buy', title: '🏡 Buy property' }, { id: 'rent', title: '🔑 Rent property' }],
    })
    expect(out).toEqual({
      kind: 'quick_replies',
      text: 'Genie\n\nHow can we help?\n\n1. 🏡 Buy property\n2. 🔑 Rent property\n\n(Tap a button or reply with the number)\n\nTap below',
      options: [{ title: '🏡 Buy property', payload: 'buy' }, { title: '🔑 Rent property', payload: 'rent' }],
    })
    expect(toIgMessageBody(out)).toMatchObject({
      text: 'Genie\n\nHow can we help?\n\n1. 🏡 Buy property\n2. 🔑 Rent property\n\n(Tap a button or reply with the number)\n\nTap below',
      quick_replies: [{ content_type: 'text', title: '🏡 Buy property', payload: 'buy' }, expect.anything()],
    })
  })
  it('list rows become quick replies; descriptions go into the text', () => {
    const out = listToQuickReplies({
      bodyText: 'Pick a topic',
      sections: [{ rows: [{ id: 'h', title: 'Hours', description: '9–6' }, { id: 'p', title: 'Pricing' }] }],
    })
    expect(out).toMatchObject({ text: 'Pick a topic\n\n1. Hours — 9–6\n2. Pricing\n\n(Tap a button or reply with the number)', options: [{ payload: 'h' }, { payload: 'p' }] })
  })
  it('caps quick replies at 13 and titles at 20 chars', () => {
    const body = toIgMessageBody({
      kind: 'quick_replies',
      text: 't',
      options: Array.from({ length: 20 }, (_, i) => ({ title: `Option number ${i} long title`, payload: `${i}` })),
    }) as { quick_replies: Array<{ title: string }> }
    expect(body.quick_replies).toHaveLength(13)
    expect(body.quick_replies[0].title.length).toBe(20)
  })
})

describe('cleanRule', () => {
  it('validates and normalises', () => {
    expect(cleanRule({ kind: 'nope', dm_text: 'x' }, false)).toHaveProperty('error')
    expect(cleanRule({ kind: 'comment', dm_text: '  ' }, false)).toHaveProperty('error')
    expect(cleanRule({ kind: 'comment', dm_text: 'Hi', keywords: ' price , ,details ', media_id: '' }, false)).toEqual({
      row: { kind: 'comment', dm_text: 'Hi', keywords: ['price', 'details'], media_id: null },
    })
    expect(cleanRule({ enabled: false }, true)).toEqual({ row: { enabled: false } })
  })
})

import { stripWhatsAppFormatting } from './api'
describe('stripWhatsAppFormatting', () => {
  it('removes WhatsApp markers but keeps normal text', () => {
    expect(stripWhatsAppFormatting('Welcome to *Genie* 🏡')).toBe('Welcome to Genie 🏡')
    expect(stripWhatsAppFormatting('Which *area*? _quick_ ~old~ ```code```')).toBe('Which area? quick old code')
    expect(stripWhatsAppFormatting('*Genie Realty* rocks')).toBe('Genie Realty rocks')
    expect(stripWhatsAppFormatting('mail a_b@x.com, snake_case_name, 2*3*4 = 24')).toBe('mail a_b@x.com, snake_case_name, 2*3*4 = 24')
    expect(stripWhatsAppFormatting('a * b * c')).toBe('a * b * c')
  })
})

import { afterEach, vi } from 'vitest'
import { igEndpoint, identifyAccount, isUnifiedToken, sendDirectMessage as sendDm, subscribeToMessages } from './api'

describe('Unified login (EAA) tokens', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('tells the two token kinds apart', () => {
    expect(isUnifiedToken('EAAGm0PX4ZCps')).toBe(true)
    expect(isUnifiedToken('IGAAxyz')).toBe(false)
  })

  it('routes calls to graph.facebook.com/{ig-user-id} for EAA tokens', () => {
    expect(igEndpoint({ token: 'EAAabc', ig_user_id: '1784' })).toMatchObject({ self: '1784' })
    expect(igEndpoint({ token: 'EAAabc', ig_user_id: '1784' }).base).toContain('graph.facebook.com')
    expect(igEndpoint('IGAAabc')).toMatchObject({ self: 'me' })
    expect(igEndpoint('IGAAabc').base).toContain('graph.instagram.com')
    expect(() => igEndpoint('EAAabc')).toThrow(/account id/)
  })

  it('finds the shared Instagram account and sends/subscribes through its id', async () => {
    const calls: Array<{ url: string; method: string; body: unknown; auth: string | null }> = []
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      calls.push({ url, method: init.method ?? 'GET', body: init.body ? JSON.parse(String(init.body)) : null, auth: new Headers(init.headers).get('authorization') })
      if (url.includes('/me/assigned_instagram_accounts')) return new Response(JSON.stringify({ data: [{ id: '1784', username: 'genierealtytest' }] }))
      if (url.endsWith('/messages')) return new Response(JSON.stringify({ message_id: 'mid.1' }))
      return new Response(JSON.stringify({ success: true }))
    })
    const me = await identifyAccount('EAAtoken')
    expect(me).toEqual({ user_id: '1784', username: 'genierealtytest', name: undefined })
    await subscribeToMessages({ token: 'EAAtoken', ig_user_id: me.user_id })
    expect(await sendDm({ token: 'EAAtoken', ig_user_id: '1784' }, 'IGSID1', { kind: 'text', text: '*Hi*' })).toBe('mid.1')
    expect(calls.map((c) => `${c.method} ${c.url.replace(/^https:\/\/graph\.facebook\.com\/v[\d.]+/, '')}`)).toEqual([
      'GET /me/assigned_instagram_accounts?fields=id,username,name',
      'POST /1784/subscribed_apps?subscribed_fields=messages,comments,messaging_postbacks,messaging_referral',
      'POST /1784/messages',
    ])
    expect(calls[2].body).toEqual({ recipient: { id: 'IGSID1' }, message: { text: 'Hi' } })
    expect(calls.every((c) => c.auth === 'Bearer EAAtoken')).toBe(true)
  })

  it('explains when no Instagram account was shared', async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ data: [] })))
    await expect(identifyAccount('EAAtoken')).rejects.toThrow(/No Instagram account was shared/)
  })
})

describe('typed answers to bot menus', async () => {
  const { matchTypedChoice, numberedChoicesText, sameMessageText, choicesFromPayload } = await import('./echo-and-choices')
  const choices = [
    { id: 'buy', title: '🏡 Buy property' },
    { id: 'rent', title: '🔑 Rent property' },
    { id: 'agent', title: '👤 Talk to agent' },
  ]
  it('maps a number, a title or an id to the choice', () => {
    expect(matchTypedChoice('1', choices)).toBe('buy')
    expect(matchTypedChoice('2.', choices)).toBe('rent')
    expect(matchTypedChoice('Buy Property', choices)).toBe('buy')
    expect(matchTypedChoice('talk to agent!', choices)).toBe('agent')
    expect(matchTypedChoice('rent', choices)).toBe('rent')
  })
  it('ignores other text and out-of-range numbers', () => {
    expect(matchTypedChoice('How are you', choices)).toBeNull()
    expect(matchTypedChoice('9', choices)).toBeNull()
    expect(matchTypedChoice('', choices)).toBeNull()
  })
  it('lists choices as numbers', () => {
    expect(numberedChoicesText(choices)).toContain('1. 🏡 Buy property\n2. 🔑 Rent property')
  })
  it('reads choices from a stored buttons or list payload', () => {
    expect(choicesFromPayload({ buttons: choices }).map((c) => c.id)).toEqual(['buy', 'rent', 'agent'])
    expect(choicesFromPayload({ sections: [{ rows: [{ id: 'a', title: 'A' }] }] })).toEqual([{ id: 'a', title: 'A' }])
    expect(choicesFromPayload(null)).toEqual([])
  })
  it('matches an echo to the saved bot text', () => {
    expect(sameMessageText('Hi! *Welcome*\n\nHow can we help?', 'Hi! Welcome How can we help?\n\n1. Buy')).toBe(true)
    expect(sameMessageText('hello', 'bye')).toBe(false)
  })
})
