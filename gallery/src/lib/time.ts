/**
 * Time formatting and day grouping, in the TRIP's timezone.
 *
 * A photo taken at 11:40pm in Goa belongs to that day, not to the next one in
 * UTC. Everything here takes an explicit IANA zone; nothing reads the server's
 * locale or offset, because the server is almost never where the trip was.
 */
import type { AlbumPhoto } from '@/lib/types'

export function dayKey(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(iso))
}

export function dayLabel(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  }).format(new Date(iso))
}

export function timeLabel(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(new Date(iso))
}

export interface DaySection {
  key: string
  label: string
  photos: AlbumPhoto[]
}

/** Group an already-ordered list into contiguous day sections. */
export function groupByDay(photos: AlbumPhoto[], timeZone: string): DaySection[] {
  const out: DaySection[] = []
  for (const photo of photos) {
    const key = dayKey(photo.takenAt, timeZone)
    const last = out[out.length - 1]
    if (last?.key === key) last.photos.push(photo)
    else out.push({ key, label: dayLabel(photo.takenAt, timeZone), photos: [photo] })
  }
  return out
}

/** "7 Nov" — the compact label used in filter chips. */
export function shortDay(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone,
    day: 'numeric',
    month: 'short',
  }).format(new Date(iso))
}
