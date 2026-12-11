/**
 * Capture time extraction — the whole product depends on it.
 *
 * Order of preference:
 *   1. EXIF DateTimeOriginal (when the shutter fired)
 *   2. EXIF CreateDate       (scanners, edited exports)
 *   3. the Telegram message date (upload time — last resort, can be hours late)
 *
 * EXIF timestamps carry no timezone. Telegram's message date does. Mixing them
 * naively shifts photos by hours, so EXIF values are interpreted in the trip's
 * timezone and the result is a real instant.
 */
import sharp from 'sharp'
import exifReader from 'exif-reader'

export interface CaptureTime {
  at: Date
  source: 'exif' | 'telegram'
}

/** "2026:11:07 06:42:11" (with optional sub-seconds) -> "2026-11-07T06:42:11", or null. */
export function parseExifDate(raw: string | undefined | null): string | null {
  if (!raw) return null
  const m = /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(raw.trim())
  if (!m) return null
  const [, y, mo, d, h, mi, s] = m
  const iso = `${y}-${mo}-${d}T${h}:${mi}:${s}`
  const probe = new Date(`${iso}Z`)
  if (Number.isNaN(probe.getTime())) return null
  // Date would happily turn 2026-02-31 into 2026-03-03. Cameras do emit such
  // values; a wrong-but-plausible date silently files photos under the wrong
  // day, so reject anything that does not round-trip exactly.
  if (
    probe.getUTCFullYear() !== Number(y) ||
    probe.getUTCMonth() + 1 !== Number(mo) ||
    probe.getUTCDate() !== Number(d)
  ) {
    return null
  }
  return iso
}

/**
 * Interpret a naive EXIF wall-clock string as a wall clock in `timeZone`,
 * returning the corresponding instant.
 *
 * No tz library: format the naive value as if it were UTC, ask Intl what that
 * instant reads as locally, and the difference is the offset.
 */
export function zonedInstant(naiveIso: string, timeZone: string): Date {
  const guess = new Date(`${naiveIso}Z`)
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour12: false,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  })
  const parts = Object.fromEntries(fmt.formatToParts(guess).map((p) => [p.type, p.value]))
  const asUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour) % 24,
    Number(parts.minute),
    Number(parts.second),
  )
  const offset = asUtc - guess.getTime()
  return new Date(guess.getTime() - offset)
}

interface ExifPhoto {
  DateTimeOriginal?: Date | string
  CreateDate?: Date | string
}

/**
 * exif-reader returns real Dates for these tags, but the source value was a
 * naive "YYYY:MM:DD HH:MM:SS" — so the Date carries the wall clock in its UTC
 * fields, which is exactly what zonedInstant expects.
 */
function naiveFromDate(value: Date | string | undefined): string | null {
  if (!value) return null
  if (typeof value === 'string') return parseExifDate(value)
  if (Number.isNaN(value.getTime())) return null
  const pad = (n: number) => String(n).padStart(2, '0')
  return (
    `${value.getUTCFullYear()}-${pad(value.getUTCMonth() + 1)}-${pad(value.getUTCDate())}` +
    `T${pad(value.getUTCHours())}:${pad(value.getUTCMinutes())}:${pad(value.getUTCSeconds())}`
  )
}

/** The native EXIF capture time (as a naive wall clock string), or null. */
export async function readExifDate(buf: Buffer): Promise<string | null> {
  try {
    const meta = await sharp(buf).metadata()
    if (!meta.exif) return null
    const parsed = exifReader(meta.exif) as { Photo?: ExifPhoto } | undefined
    const photo = parsed?.Photo
    return naiveFromDate(photo?.DateTimeOriginal) ?? naiveFromDate(photo?.CreateDate)
  } catch {
    // unreadable or absent EXIF is not fatal — the message date takes over
    return null
  }
}

export async function readCaptureTime(
  buf: Buffer,
  messageEpochSeconds: number,
  timeZone: string,
): Promise<CaptureTime> {
  const exif = await readExifDate(buf)
  if (exif) return { at: zonedInstant(exif, timeZone), source: 'exif' }
  return { at: new Date(messageEpochSeconds * 1000), source: 'telegram' }
}
