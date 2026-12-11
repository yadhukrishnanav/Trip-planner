import { revalidateTag } from 'next/cache'

/**
 * POST /api/revalidate  { tag: "trip:goa-2026" }
 * Called by the ingest worker after a batch. Secret-gated, POST-only, no side
 * effects beyond cache invalidation.
 */
export async function POST(req: Request) {
  const secret = process.env.REVALIDATE_SECRET
  if (!secret) return Response.json({ error: 'revalidation not configured' }, { status: 503 })
  if (req.headers.get('x-revalidate-secret') !== secret) {
    return Response.json({ error: 'Unauthorized' }, { status: 401 })
  }

  let body: { tag?: unknown }
  try {
    body = await req.json()
  } catch {
    return Response.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  const tag = typeof body.tag === 'string' ? body.tag : ''
  if (!/^trip:[a-z0-9-]{1,80}$/.test(tag)) {
    return Response.json({ error: 'tag must look like trip:<slug>' }, { status: 400 })
  }

  // Next 16 requires the cache life argument; 'max' means "expire everything
  // tagged", which is what a new photo means here.
  revalidateTag(tag, 'max')
  return Response.json({ ok: true, tag })
}
