/**
 * Auth primitives: admin sessions and share-link sessions.
 *
 * Choices worth naming, because the donor repo got them wrong:
 *  · passcodes are scrypt-hashed (async, so a login does not block the event
 *    loop) — never sha256, and never compared with ===.
 *  · sessions are random 32-byte tokens; only their sha256 is stored, so a
 *    database dump cannot be replayed as a login.
 *  · cookies are httpOnly + SameSite=Lax, never query parameters.
 */
import crypto from 'node:crypto'
import { promisify } from 'node:util'
import { query, queryOne } from '@/lib/db'

const scrypt = promisify(crypto.scrypt) as (pw: string, salt: string, len: number) => Promise<Buffer>

export const ADMIN_COOKIE = 'ta_admin'
export const ADMIN_TTL_DAYS = 14
export const SHARE_COOKIE_PREFIX = 'ta_share_'

export async function hashPassphrase(passphrase: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString('hex')
  const hash = await scrypt(passphrase, salt, 32)
  return `${salt}:${hash.toString('hex')}`
}

export async function verifyPassphrase(passphrase: string, stored: string): Promise<boolean> {
  const [salt, hash] = stored.split(':')
  if (!salt || !hash) return false
  const candidate = await scrypt(passphrase, salt, 32)
  const expected = Buffer.from(hash, 'hex')
  // Guard the length first: timingSafeEqual throws on a mismatch.
  if (expected.length !== candidate.length) return false
  return crypto.timingSafeEqual(expected, candidate)
}

export function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex')
}

export function newToken(): string {
  return crypto.randomBytes(32).toString('base64url')
}

/** URL-safe, unguessable, and short enough to paste into a group chat. */
export function newShareSlug(): string {
  return crypto.randomBytes(9).toString('base64url').replace(/[-_]/g, '').slice(0, 10)
}

/* -------------------------------- admin -------------------------------- */

export async function createAdminSession(): Promise<{ token: string; expiresAt: Date }> {
  const token = newToken()
  const expiresAt = new Date(Date.now() + ADMIN_TTL_DAYS * 24 * 60 * 60 * 1000)
  await query('insert into admin_session (token_hash, expires_at) values ($1, $2)', [sha256(token), expiresAt])
  return { token, expiresAt }
}

export async function adminFromToken(token: string | undefined): Promise<boolean> {
  if (!token) return false
  const row = await queryOne<{ id: string }>(
    'select id from admin_session where token_hash = $1 and expires_at > now()',
    [sha256(token)],
  )
  return Boolean(row)
}

export async function destroyAdminSession(token: string | undefined): Promise<void> {
  if (!token) return
  await query('delete from admin_session where token_hash = $1', [sha256(token)])
}

/* ------------------------------ share link ------------------------------ */

export async function createShareSession(albumId: string, days = 30): Promise<{ token: string; expiresAt: Date }> {
  const token = newToken()
  const expiresAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000)
  await query('insert into album_session (album_id, token_hash, expires_at) values ($1, $2, $3)', [
    albumId,
    sha256(token),
    expiresAt,
  ])
  return { token, expiresAt }
}

export async function hasShareSession(albumId: string, token: string | undefined): Promise<boolean> {
  if (!token) return false
  const row = await queryOne<{ id: string }>(
    'select id from album_session where album_id = $1 and token_hash = $2 and expires_at > now()',
    [albumId, sha256(token)],
  )
  return Boolean(row)
}

export function shareCookieName(shareSlug: string): string {
  return `${SHARE_COOKIE_PREFIX}${shareSlug}`
}

/**
 * Cookie path for a share session.
 *
 * The name is already per-album, so a single wider path keeps browsers from
 * sending one album's session to every share route. It has to be wider than
 * `/s/<slug>` because the page and its pagination endpoint live at different
 * paths — scoping to the page alone would leave a locked album unable to page
 * past the first 40 photos.
 */
export const SHARE_COOKIE_PATH = '/'

/** Only enforce attribute matching in production; localhost is plain http. */
export function shareCookieSecurity() {
  return process.env.NODE_ENV === 'production' ? { secure: true } : {}
}

/** Best-effort in-memory throttle; the passphrase stays the real lock. */
const attempts = new Map<string, number[]>()
export function allowAttempt(key: string, limit = 10, windowMs = 60_000): boolean {
  const now = Date.now()
  const recent = (attempts.get(key) ?? []).filter((t) => now - t < windowMs)
  if (recent.length >= limit) {
    attempts.set(key, recent)
    return false
  }
  recent.push(now)
  attempts.set(key, recent)
  if (attempts.size > 1000) {
    for (const [k, v] of attempts) if (v.every((t) => now - t >= windowMs)) attempts.delete(k)
  }
  return true
}
