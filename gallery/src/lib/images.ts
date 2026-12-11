/**
 * Image pipeline: original bytes -> web + thumb derivatives.
 *
 * Two traps this file exists to avoid:
 *
 * 1. ORIENTATION. sharp's .rotate() only bakes rotation into the OUTPUT pixels.
 *    metadata() still reports the pre-rotation width/height. Store those and a
 *    portrait phone photo renders as a rotated tile in the album grid. So we
 *    read orientation ourselves and swap width/height when it is 5,6,7,8.
 *
 * 2. NEVER UPSCALE, NEVER TRUST THE INPUT. A 400px WhatsApp-forwarded image must
 *    stay 400px, and a corrupt file must fail loudly here rather than later.
 */
import sharp from 'sharp'

export const WEB_EDGE = 2000
export const THUMB_EDGE = 640
export const WEB_QUALITY = 82
export const THUMB_QUALITY = 72

export interface Variants {
  /**
   * 2000px derivative. `null` from `makeThumb` — ingest deliberately does not
   * produce it, because storing one per photo is what made the free tier fill
   * up. It is generated when an album is published instead.
   */
  web: Buffer | null
  thumb: Buffer
  /** post-orientation, i.e. the dimensions a browser will paint */
  width: number
  height: number
  /** average colour as #rrggbb, for the grid placeholder */
  dominant: string
}

/** EXIF orientation 5..8 means the image is stored rotated 90 degrees. */
export function isQuarterTurn(orientation: number | undefined): boolean {
  return orientation === 5 || orientation === 6 || orientation === 7 || orientation === 8
}

/** Swap dimensions if the stored orientation rotates the image by 90 degrees. */
export function displayedSize(
  width: number | undefined,
  height: number | undefined,
  orientation: number | undefined,
): { width: number; height: number } {
  const w = width ?? 0
  const h = height ?? 0
  return isQuarterTurn(orientation) ? { width: h, height: w } : { width: w, height: h }
}

function toHex(r: number, g: number, b: number): string {
  const c = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0')
  return `#${c(r)}${c(g)}${c(b)}`
}

/**
 * Ingest-time derivative: the thumbnail, and nothing else.
 *
 * 39 KB instead of 238 KB per photo. The full-size copy is paid for only when a
 * photo is actually published to an album someone can open — see `makeWeb`.
 */
export async function makeThumb(buf: Buffer): Promise<Variants> {
  const all = await makeVariants(buf)
  return { ...all, web: null }
}

/** The 2000px copy, generated at publish time for one photo at a time. */
export async function makeWeb(buf: Buffer): Promise<Buffer> {
  return sharp(buf)
    .rotate()
    .resize({ width: WEB_EDGE, height: WEB_EDGE, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: WEB_QUALITY, mozjpeg: true })
    .toBuffer()
}

export async function makeVariants(buf: Buffer): Promise<Variants> {
  const meta = await sharp(buf).metadata()
  const orientation = meta.orientation
  const { width, height } = displayedSize(meta.width, meta.height, orientation)
  if (!width || !height) throw new Error('image has no usable dimensions')

  // .rotate() with no argument applies the EXIF orientation and strips the tag,
  // so the derivatives are always upright regardless of how the phone wrote them.
  const base = () => sharp(buf).rotate()

  const web = await base()
    .resize({ width: WEB_EDGE, height: WEB_EDGE, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: WEB_QUALITY, mozjpeg: true })
    .toBuffer()

  const thumb = await base()
    .resize({ width: THUMB_EDGE, height: THUMB_EDGE, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: THUMB_QUALITY, mozjpeg: true })
    .toBuffer()

  // 1x1 resize is the cheapest reliable way to get an average colour.
  const { data } = await base()
    .resize(1, 1, { fit: 'fill' })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })
  const [r, g, b] = [data[0] ?? 0, data[1] ?? 0, data[2] ?? 0]

  return { web, thumb, width, height, dominant: toHex(r, g, b) }
}

/** Poster frame for a video, when ffmpeg is available on the ingest host. */
export async function videoPoster(filePath: string): Promise<Buffer | null> {
  const { execFile } = await import('node:child_process')
  const { promisify } = await import('node:util')
  const run = promisify(execFile)
  try {
    const { stdout } = await run(
      'ffmpeg',
      ['-v', 'error', '-ss', '1', '-i', filePath, '-frames:v', '1', '-f', 'image2pipe', '-vcodec', 'mjpeg', '-'],
      { encoding: 'buffer', maxBuffer: 24 * 1024 * 1024 },
    )
    return Buffer.from(stdout)
  } catch {
    return null
  }
}

export async function videoDuration(filePath: string): Promise<number | null> {
  const { execFile } = await import('node:child_process')
  const { promisify } = await import('node:util')
  const run = promisify(execFile)
  try {
    const { stdout } = await run('ffprobe', [
      '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', filePath,
    ])
    const secs = Number.parseFloat(stdout.trim())
    return Number.isFinite(secs) ? Math.round(secs) : null
  } catch {
    return null
  }
}
