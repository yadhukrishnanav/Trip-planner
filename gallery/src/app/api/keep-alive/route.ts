import { query } from '@/lib/db'

/**
 * GET /api/keep-alive — daily Vercel cron.
 *
 * Supabase pauses free projects after ~a week of inactivity, which for a trip
 * album that goes quiet between trips is a real risk. One cheap query a day
 * resets the window.
 *
 * Unlike the donor repo's equivalent, this is authenticated by default: if
 * CRON_SECRET is unset it refuses to run rather than becoming a public endpoint
 * that mutates state. It also does nothing but touch the database — no purges,
 * no self-tests, no Telegram calls — so a bot hitting it loops costs nothing.
 */
export const dynamic = 'force-dynamic'

export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET
  if (!secret) return Response.json({ error: 'not configured' }, { status: 503 })
  if (req.headers.get('authorization') !== `Bearer ${secret}`) {
    return Response.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    await query('select 1')
    return Response.json({ ok: true, at: new Date().toISOString() })
  } catch (err) {
    console.error('[keep-alive]', err)
    return Response.json({ ok: false }, { status: 500 })
  }
}
