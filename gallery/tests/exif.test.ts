import { describe, expect, it } from 'vitest'
import { parseExifDate, zonedInstant } from '@/lib/exif'
import { displayedSize, isQuarterTurn } from '@/lib/images'

describe('parseExifDate', () => {
  it('reads the standard EXIF format', () => {
    expect(parseExifDate('2026:11:07 06:42:11')).toBe('2026-11-07T06:42:11')
  })

  it('ignores sub-seconds and surrounding noise', () => {
    expect(parseExifDate('2026:11:07 06:42:11.42')).toBe('2026-11-07T06:42:11')
  })

  it('rejects empty, missing and malformed values', () => {
    expect(parseExifDate(undefined)).toBeNull()
    expect(parseExifDate('')).toBeNull()
    expect(parseExifDate('2026-11-07')).toBeNull()
    expect(parseExifDate('not a date')).toBeNull()
  })

  it('rejects an impossible calendar date rather than rolling it over', () => {
    // 2026-02-31 is not a real day; Date would otherwise normalise it to March.
    expect(parseExifDate('2026:02:31 10:00:00')).toBeNull()
  })
})

describe('zonedInstant', () => {
  it('interprets a naive EXIF clock in the trip timezone', () => {
    // 07:00 in Kolkata (UTC+5:30) is 01:30 UTC.
    const at = zonedInstant('2026-11-07T07:00:00', 'Asia/Kolkata')
    expect(at.toISOString()).toBe('2026-11-07T01:30:00.000Z')
  })

  it('handles a zone west of UTC', () => {
    const at = zonedInstant('2026-11-07T07:00:00', 'America/New_York')
    expect(at.toISOString()).toBe('2026-11-07T12:00:00.000Z')
  })

  it('keeps a UTC trip exactly as written', () => {
    expect(zonedInstant('2026-11-07T07:00:00', 'UTC').toISOString()).toBe('2026-11-07T07:00:00.000Z')
  })
})

describe('orientation', () => {
  it('treats 5..8 as a quarter turn', () => {
    for (const o of [5, 6, 7, 8]) expect(isQuarterTurn(o)).toBe(true)
    for (const o of [undefined, 1, 2, 3, 4]) expect(isQuarterTurn(o)).toBe(false)
  })

  it('reports painted dimensions, not stored ones', () => {
    // A phone stores a portrait photo as 4032x3024 + orientation 6.
    expect(displayedSize(4032, 3024, 6)).toEqual({ width: 3024, height: 4032 })
    expect(displayedSize(4032, 3024, 1)).toEqual({ width: 4032, height: 3024 })
    expect(displayedSize(undefined, undefined, 6)).toEqual({ width: 0, height: 0 })
  })
})
