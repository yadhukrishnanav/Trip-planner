import { cookies } from 'next/headers'
import { ADMIN_COOKIE, destroyAdminSession } from '@/lib/auth'

/** POST /api/admin/logout — revokes the session server-side, not just the cookie. */
export async function POST() {
  const jar = await cookies()
  const token = jar.get(ADMIN_COOKIE)?.value
  await destroyAdminSession(token)
  jar.delete(ADMIN_COOKIE)
  return Response.json({ ok: true })
}
