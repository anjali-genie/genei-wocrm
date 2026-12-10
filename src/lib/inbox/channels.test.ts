import { describe, expect, it } from 'vitest'
import { conversationChannel, filterByChannel, parseInboxChannel, unreadChatsByChannel } from './channels'

const chats = [
  { id: 'a', channel: 'whatsapp' as const, unread_count: 2 },
  { id: 'b', channel: undefined, unread_count: 0 },
  { id: 'c', channel: 'instagram' as const, unread_count: 1 },
  { id: 'd', channel: 'instagram' as const, unread_count: 0 },
]

describe('inbox channels', () => {
  it('treats chats without a channel as WhatsApp', () => {
    expect(conversationChannel({ channel: undefined })).toBe('whatsapp')
  })
  it('filters by channel', () => {
    expect(filterByChannel(chats, 'all').map((c) => c.id)).toEqual(['a', 'b', 'c', 'd'])
    expect(filterByChannel(chats, 'whatsapp').map((c) => c.id)).toEqual(['a', 'b'])
    expect(filterByChannel(chats, 'instagram').map((c) => c.id)).toEqual(['c', 'd'])
  })
  it('counts chats with unread messages per channel', () => {
    expect(unreadChatsByChannel(chats)).toEqual({ all: 2, whatsapp: 1, instagram: 1 })
  })
  it('parses ?channel=', () => {
    expect(parseInboxChannel('instagram')).toBe('instagram')
    expect(parseInboxChannel('nope')).toBe('all')
    expect(parseInboxChannel(null)).toBe('all')
  })
})
