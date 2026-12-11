/**
 * Download tokens for originals.
 *
 * The originals live in Telegram, reachable only from the ingest host (a local
 * bot API server on a private network). The web app is the thing that knows
 * whether a given viewer is entitled to a given photo; the ingest host is the
 * thing that has the bytes. A token is how the first tells the second.
 *
 * Properties, deliberately:
 *   · stateless and HMAC-signed — the ingest host verifies without a DB read,
 *     and nothing needs to be cleaned up when a token expires;
 *   · scoped to ONE photo and expiring in minutes, so a leaked URL is not a
 *     permanent back door the way a signed storage URL would be;
 *   · never minted for a viewer who has not already passed the album check.
 *
 * The secret must be identical on both hosts. If it is absent the feature
 * fails closed rather than falling back to an unauthenticated endpoint.
 */
import crypto from 'node:crypto'

export const DOWNLOAD_TOKEN_TTL_MS = 10 * 60_000

function secret(): string {
  const value = process.env.ORIGINAL_DOWNLOAD_SECRET ?? ''
  if (!value) throw new Error('ORIGINAL_DOWNLOAD_SECRET is not set')
  return value
}

export function originalsHost(): string {
  return (process.env.ORIGINALS_HOST ?? '').replace(/\/+$/, '')
}

function sign(photoId: string, exp: number): string {
  return crypto.createHmac('sha256', secret()).update(`${photoId}.${exp}`).digest('base64url')
}

/** A URL on the ingest host that streams this photo's original. */
export function mintDownloadUrl(photoId: string, now = Date.now()): string {
  const base = originalsHost()
  if (!base) throw new Error('ORIGINALS_HOST is not set')
  const exp = Math.floor((now + DOWNLOAD_TOKEN_TTL_MS) / 1000)
  const query = new URLSearchParams({ exp: String(exp), sig: sign(photoId, exp) })
  return `${base}/dl/${photoId}?${query}`
}

/**
 * Verify a token. Compared in constant time and checked for expiry — the ingest
 * host calls this, and so do the tests, because the two must agree exactly.
 */
export function verifyDownloadToken(photoId: string, exp: string | null, sig: string | null, now = Date.now()): boolean {
  if (!exp || !sig) return false
  const expiresAt = Number(exp)
  if (!Number.isFinite(expiresAt)) return false
  if (expiresAt * 1000 <= now) return false

  const expected = Buffer.from(sign(photoId, expiresAt))
  const given = Buffer.from(sig)
  if (expected.length !== given.length) return false
  return crypto.timingSafeEqual(expected, given)
}
