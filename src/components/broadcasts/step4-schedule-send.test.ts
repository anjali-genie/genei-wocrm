import { describe, it, expect } from 'vitest'
import { validateSchedule } from './step4-schedule-send'

/** `datetime-local` string for a moment `minutes` after `now`, local time. */
function local(now: number, minutes: number): string {
  const d = new Date(now + minutes * 60_000)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

describe('validateSchedule', () => {
  const now = new Date('2026-12-10T10:00:30').getTime()

  it('asks for a time when empty', () => {
    expect(validateSchedule('', now)).toBe('pickTime')
  })
  it('rejects times in the past or under 5 minutes away', () => {
    expect(validateSchedule(local(now, -10), now)).toBe('scheduleTooSoon')
    expect(validateSchedule(local(now, 2), now)).toBe('scheduleTooSoon')
  })
  it('accepts a time later today or next week', () => {
    expect(validateSchedule(local(now, 10), now)).toBeNull()
    expect(validateSchedule(local(now, 7 * 24 * 60), now)).toBeNull()
  })
  it('rejects more than 30 days ahead', () => {
    expect(validateSchedule(local(now, 31 * 24 * 60), now)).toBe('scheduleTooFar')
  })
})
