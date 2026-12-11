import { loadTrip, loadPhotos } from '@/lib/album'

/**
 * GET /api/t/[slug]?cursor=
 * Cursor pagination for the trip's chronological stream.
 */
export const dynamic = 'force-dynamic'

export async function GET(req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params
  const trip = await loadTrip(slug)
  if (!trip) return Response.json({ error: 'Not found' }, { status: 404 })

  const cursor = new URL(req.url).searchParams.get('cursor')
  const { photos, nextCursor } = await loadPhotos({ tripId: trip.trip.id, cursor })
  return Response.json({ photos, nextCursor })
}
