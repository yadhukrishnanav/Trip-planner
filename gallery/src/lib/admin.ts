/**
 * Admin access checks. Server-only.
 *
 * The session cookie holds a random token; the database holds only its sha256.
 * All admin routes call `requireAdmin()` first — there is no route that trusts a
 * header or a query parameter.
 */
import { cookies } from 'next/headers'
import { ADMIN_COOKIE, adminFromToken } from '@/lib/auth'

export async function isAdmin(): Promise<boolean> {
  const jar = await cookies()
  return adminFromToken(jar.get(ADMIN_COOKIE)?.value)
}

/** For server components: returns false rather than throwing. */
export async function currentAdmin(): Promise<boolean> {
  return isAdmin()
}

/** For route handlers: a ready-made 401 when not signed in. */
export async function requireAdmin(): Promise<Response | null> {
  if (await isAdmin()) return null
  return Response.json({ error: 'Unauthorized' }, { status: 401 })
}
