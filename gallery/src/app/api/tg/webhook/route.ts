import { recordUpdate } from '@/ingest/process'

/**
 * POST /api/tg/webhook
 *
 * In production this lives on the always-on ingest host next to the local bot
 * API server (spec §1), because that is where the files already are. It is kept
 * here too so the pipeline can be exercised end-to-end in development.
 *
 * Rule: verify, record, answer 200, do nothing else. Telegram retries any
 * non-2xx and gives up in seconds, so all real work is deferred to the queue.
 */
export const dynamic = 'force-dynamic'
export const maxDuration = 10

export async function POST(req: Request) {
  const secret = process.env.WEBHOOK_SECRET
  if (secret && req.headers.get('x-telegram-bot-api-secret-token') !== secret) {
    return new Response('Forbidden', { status: 403 })
  }

  let update: unknown
  try {
    update = await req.json()
  } catch {
    return Response.json({ ok: true, ignored: 'invalid json' })
  }

  if (typeof update !== 'object' || update === null || !('update_id' in update)) {
    return Response.json({ ok: true, ignored: 'no update_id' })
  }

  try {
    const result = await recordUpdate(update as Parameters<typeof recordUpdate>[0])
    // `created: false` is expected traffic (a webhook retry), never an error.
    return Response.json({ ok: true, duplicate: result ? !result.created : true })
  } catch (err) {
    console.error('[webhook] record failed:', err)
    // A non-2xx makes Telegram retry, which is exactly right for a transient DB failure.
    return Response.json({ error: 'could not record update' }, { status: 500 })
  }
}
