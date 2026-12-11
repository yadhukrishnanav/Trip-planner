import { describe, expect, it } from 'vitest'
import { justify } from '@/lib/justify'
import { groupByDay } from '@/lib/time'
import type { AlbumPhoto } from '@/lib/types'

const WIDTH = 1000
const GAP = 6

function photos(ratios: number[]): AlbumPhoto[] {
  return ratios.map((ratio, i) => ({
    id: `p${i}`,
    albumId: null,
    albumTitle: null,
    caption: '',
    width: Math.round(ratio * 1000),
    height: 1000,
    ratio,
    blurColor: '#ccc',
    takenAt: new Date(Date.UTC(2026, 10, 7, 6, 0, i)).toISOString(),
    source: 'exif',
    member: null,
    reactions: 0,
    isVideo: false,
    durationSec: null,
  }))
}

const sumRow = (row: { items: Array<{ width: number }> }, gap: number) =>
  row.items.reduce((n, i) => n + i.width, 0) + gap * (row.items.length - 1)

describe('justify', () => {
  it('never returns an empty row', () => {
    for (const row of justify([], { targetHeight: 240, gap: GAP, containerWidth: WIDTH })) expect(row.items.length).toBeGreaterThan(0)
  })

  it('keeps every photo, in order, exactly once', () => {
    const input = photos([1.5, 0.75, 1, 1, 1.33, 0.56, 2, 1.2, 0.9])
    const out = justify(input, { targetHeight: 240, gap: GAP, containerWidth: WIDTH })
    const flat = out.flatMap((r) => r.items.map((i) => i.photo.id))
    expect(flat).toEqual(input.map((p) => p.id))
  })

  it('fills complete rows to the container width within a pixel', () => {
    const out = justify(photos([1.5, 0.75, 1, 1, 1.33, 2, 1.2, 0.9, 1.1, 0.8]), { targetHeight: 240, gap: GAP, containerWidth: WIDTH })
    // every row except possibly the last is justified flush
    for (const row of out.slice(0, -1)) {
      expect(Math.abs(sumRow(row, GAP) - WIDTH)).toBeLessThanOrEqual(1)
    }
  })

  it('does not stretch a lone last photo to full width', () => {
    // Three 3:2 photos fill a row; the fourth is left over on its own.
    const out = justify(photos([1.5, 1.5, 1.5, 1]), { targetHeight: 240, gap: GAP, containerWidth: WIDTH })
    const last = out[out.length - 1]
    expect(last?.items.length).toBe(1)
    expect(sumRow(last!, GAP)).toBeLessThan(WIDTH * 0.75)
  })

  it('clamps absurd aspect ratios instead of producing 12px slivers', () => {
    const out = justify(photos([0.01, 20, 0.02]), { targetHeight: 240, gap: GAP, containerWidth: WIDTH })
    for (const row of out) {
      for (const item of row.items) expect(item.width).toBeGreaterThan(20)
      expect(row.height).toBeGreaterThanOrEqual(120)
    }
  })

  it('is deterministic — the same input always yields the same layout', () => {
    const input = photos([1.5, 0.75, 1, 1.33])
    expect(justify(input, { targetHeight: 240, gap: GAP, containerWidth: WIDTH })).toEqual(justify(input, { targetHeight: 240, gap: GAP, containerWidth: WIDTH }))
  })
})

describe('groupByDay', () => {
  it('splits at local midnight in the trip timezone, not UTC', () => {
    // Kolkata is UTC+5:30, so local midnight falls at 18:30Z.
    const list: AlbumPhoto[] = [
      { ...photos([1])[0]!, id: 'a', takenAt: '2026-11-07T18:20:00.000Z' }, // 23:50 on the 7th
      { ...photos([1])[0]!, id: 'b', takenAt: '2026-11-07T18:40:00.000Z' }, // 00:10 on the 8th
    ]
    const days = groupByDay(list, 'Asia/Kolkata')
    expect(days).toHaveLength(2)
    expect(days[0]?.photos.map((p) => p.id)).toEqual(['a'])
    expect(days[1]?.photos.map((p) => p.id)).toEqual(['b'])
    expect(days[1]?.label).toContain('8')
    expect(days[0]?.key).toBe('2026-11-07')
    expect(days[1]?.key).toBe('2026-11-08')
  })

  it('keeps one section per contiguous day', () => {
    const list: AlbumPhoto[] = [
      { ...photos([1])[0]!, id: 'a', takenAt: '2026-11-07T04:00:00.000Z' },
      { ...photos([1])[0]!, id: 'b', takenAt: '2026-11-07T14:00:00.000Z' },
    ]
    expect(groupByDay(list, 'Asia/Kolkata')).toHaveLength(1)
  })
})
