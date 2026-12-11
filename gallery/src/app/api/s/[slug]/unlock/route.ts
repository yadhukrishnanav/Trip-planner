import { cookies } from 'next/headers'
import { findShareAlbum } from '@/lib/album'
import {
  allowAttempt,
  createShareSession,
  shareCookieName,
  SHARE_COOKIE_PATH,
  verifyPassphrase,
} from '@/lib/auth'

/**
 * POST /api/s/[slug]/unlock { passphrase }
 * Exchanges a correct passphrase for an httpOnly cookie scoped to this album.
 */
export async function POST(req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params

  if (!allowAttempt(`unlock:${slug}`, 10)) {
    return Response.json({ error: 'Too many attempts — wait a minute.' }, { status: 429 })
  }

  const album = await findShareAlbum(slug)
  if (!album || !album.is_public) return Response.json({ error: 'Album not found.' }, { status: 404 })
  if (album.expires_at && album.expires_at.getTime() < Date.now()) {
    return Response.json({ error: 'This link has expired.' }, { status: 410 })
  }

  let body: { passphrase?: unknown }
  try {
    body = await req.json()
  } catch {
    return Response.json({ error: 'Invalid request.' }, { status: 400 })
  }

  const passphrase = typeof body.passphrase === 'string' ? body.passphrase : ''
  if (!passphrase) return Response.json({ error: 'Enter the passphrase.' }, { status: 400 })

  if (!album.passphrase_hash || !(await verifyPassphrase(passphrase, album.passphrase_hash))) {
    // Same message for "no passphrase set" and "wrong passphrase": the second
    // should never be inferable from the first.
    return Response.json({ error: 'That passphrase is not right.' }, { status: 401 })
  }

  const session = await createShareSession(album.id)
  const jar = await cookies()
  jar.set(shareCookieName(slug), session.token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    // One path for page and API; the per-slug name keeps albums apart.
    path: SHARE_COOKIE_PATH,
    expires: session.expiresAt,
  })

  return Response.json({ ok: true })
}
