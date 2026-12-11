import { cookies } from 'next/headers'
import { queryOne } from '@/lib/db'
import { ADMIN_COOKIE, allowAttempt, createAdminSession, verifyPassphrase } from '@/lib/auth'

/**
 * POST /api/admin/login { email, passphrase }
 *
 * Generic failure message on purpose: an attacker must not learn whether the
 * email exists. The rate limit is per-ip-ish and deliberately coarse — it raises
 * the cost of guessing without pretending to be a global lock.
 */
export async function POST(req: Request) {
  if (!allowAttempt('admin-login', 8)) {
    return Response.json({ error: 'Too many attempts — wait a minute.' }, { status: 429 })
  }

  let body: { email?: unknown; passphrase?: unknown }
  try {
    body = await req.json()
  } catch {
    return Response.json({ error: 'Invalid request.' }, { status: 400 })
  }

  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
  const passphrase = typeof body.passphrase === 'string' ? body.passphrase : ''
  if (!email || !passphrase) {
    return Response.json({ error: 'Email and passphrase are required.' }, { status: 400 })
  }

  const user = await queryOne<{ id: string; pass_hash: string }>(
    'select id, pass_hash from admin_user where lower(email) = $1',
    [email],
  )

  // Always run a verification so a missing user and a wrong passphrase take
  // comparable time.
  const stored = user?.pass_hash ?? 'x:00'
  const ok = await verifyPassphrase(passphrase, stored)
  if (!user || !ok) {
    return Response.json({ error: 'Those details did not match.' }, { status: 401 })
  }

  const session = await createAdminSession()
  const jar = await cookies()
  jar.set(ADMIN_COOKIE, session.token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    expires: session.expiresAt,
  })

  return Response.json({ ok: true })
}
