import { openShare } from '@/lib/share'
import { loadPhotos } from '@/lib/album'

/**
 * GET /api/s/[slug]?cursor=
 *
 * Pagination for a share link. It reuses `openShare`, so an expired, revoked or
 * still-locked album cannot page photos out through the API even though the page
 * itself is locked. The album id comes from the slug — never from the client.
 */
export const dynamic = 'force-dynamic'

export async function GET(req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params
  const result = await openShare(slug)
  if (result.kind === 'missing') return Response.json({ error: 'Not found' }, { status: 404 })
  if (result.kind === 'expired') return Response.json({ error: 'Expired' }, { status: 410 })
  if (result.kind === 'locked') return Response.json({ error: 'Locked' }, { status: 401 })

  const cursor = new URL(req.url).searchParams.get('cursor')
  // Scope comes from the server-side share row, never from the request. An
  // empty album has no photos to read an album id from, so the id must not be
  // inferred from the first photo.
  const { photos, nextCursor } = await loadPhotos({
    tripId: result.album.trip.id,
    albumId: result.scope.albumId,
    cursor,
  })

  return Response.json(
    { photos, nextCursor },
    { headers: { 'Cache-Control': 'private, max-age=30' } },
  )
}
