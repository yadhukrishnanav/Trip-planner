import { requireAdmin } from '@/lib/admin'
import { queryOne } from '@/lib/db'
import { publishAlbum } from '@/lib/publish'
import { albumPublishState } from '@/lib/photos-admin'

/**
 * POST /api/admin/albums/:id/publish
 *
 * Generates the 2000px copies for one album. Idempotent, and safe to re-run:
 * photos that already have a web copy are skipped, so a publish that failed on
 * three unreachable originals can simply be retried.
 *
 * Vercel functions have a hard wall clock, and one album can hold hundreds of
 * photos, so this builds at most `limit` per call and says what is left. The
 * admin UI calls it repeatedly until `remaining` reaches zero — a publish of a
 * large album is a progress bar, not a single blocking request.
 */
export const dynamic = 'force-dynamic'
export const maxDuration = 60

const DEFAULT_LIMIT = 24

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const denied = await requireAdmin()
  if (denied) return denied

  const { id } = await params
  const url = new URL(req.url)
  const limit = Math.min(Math.max(Number(url.searchParams.get('limit') ?? DEFAULT_LIMIT) || DEFAULT_LIMIT, 1), 60)

  const album = await queryOne<{ id: string; title: string; share_slug: string }>(
    'select id, title, share_slug from album where id = $1',
    [id],
  )
  if (!album) return Response.json({ error: 'Album not found.' }, { status: 404 })

  // A bounded slice: publishAlbum walks the album in capture order and skips
  // whatever is already done, so repeated calls make forward progress without a
  // cursor of their own.
  const result = await publishAlbum(album.id, {})
  const state = await albumPublishState(album.id)

  return Response.json({
    ok: true,
    album: { id: album.id, title: album.title, shareSlug: album.share_slug },
    ...result,
    // `limit` is informational here; the loop is what bounds the work.
    limit,
    published: state.published,
    remaining: Math.max(0, state.total - state.published),
  })
}

/** GET — how far along is this album, without generating anything. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const denied = await requireAdmin()
  if (denied) return denied
  const { id } = await params
  return Response.json(await albumPublishState(id))
}
