import { queryOne } from '@/lib/db'
import { readTier } from '@/lib/publish'
import { openShare } from '@/lib/share'
import { isAdmin } from '@/lib/admin'
import { mintDownloadUrl, originalsHost } from '@/lib/downloads'

/**
 * GET /api/photo/[id]?size=thumb|web|poster|original&download=1
 *
 * Cache policy is per-visibility. The donor repo marked password-gated photos
 * `public, max-age=31536000, immutable`, which lets a shared proxy or device
 * keep client photos long after the album is deleted; here only genuinely
 * indexable (public) trips get the long public cache.
 *
 * `size=original` is different in kind from the others: the bytes are not in
 * storage at all. They are in Telegram, reachable only from the ingest host, so
 * this route authorises the viewer and then redirects to a short-lived signed
 * URL there. Storage never sees an original.
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const url = new URL(req.url)
  const size = (url.searchParams.get('size') ?? 'thumb') as 'thumb' | 'web' | 'poster' | 'original'
  const download = url.searchParams.get('download') === '1'

  // Shape check first: a bad uuid would otherwise reach Postgres as a cast error.
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    return new Response('Not found', { status: 404 })
  }

  const photo = await queryOne<{
    id: string
    trip_id: string
    album_id: string | null
    web_key: string
    thumb_key: string
    poster_key: string
    caption: string
    is_published: boolean
    is_indexable: boolean
  }>(
    `select p.id, p.trip_id, p.album_id, p.web_key, p.thumb_key, p.poster_key, p.caption,
            t.is_published, t.is_indexable
       from photo p
       join trip t on t.id = p.trip_id
      where p.id = $1
        and p.hidden = false
        and p.deleted_at is null
        and p.tombstoned_at is null`,
    [id],
  )
  if (!photo || !photo.is_published) return new Response('Not found', { status: 404 })

  if (size === 'original') {
    const allowed = await mayDownloadOriginal(photo)
    if (!allowed) return new Response('Not found', { status: 404 })
    if (!originalsHost() || !process.env.ORIGINAL_DOWNLOAD_SECRET) {
      // Configured to fail closed: an unset secret must not degrade into an
      // open endpoint, and the album keeps working without the download.
      return new Response('Downloads are not configured', { status: 503 })
    }
    return new Response(null, {
      status: 302,
      headers: {
        Location: mintDownloadUrl(photo.id),
        // Never let a CDN or browser keep a redirect that outlives its token.
        'Cache-Control': 'no-store',
      },
    })
  }

  const tier = await readTier(photo, size)
  if (!tier) return new Response('Not found', { status: 404 })

  const headers: Record<string, string> = {
    'Content-Type': 'image/jpeg',
    'Content-Length': String(tier.buf.length),
    'Cache-Control': photo.is_indexable
      ? 'public, max-age=31536000, immutable'
      : 'private, max-age=300, must-revalidate',
  }
  // Say which tier was served: a fallback thumb standing in for a web copy is
  // worth knowing about when a viewer reports a soft image.
  if (tier.actual !== size) headers['X-Served-Size'] = tier.actual

  if (download) {
    const safe = (photo.caption || photo.id).replace(/[^A-Za-z0-9-_ ]/g, '').trim().slice(0, 60) || photo.id
    headers['Content-Disposition'] = `attachment; filename="${safe}.jpg"`
  }

  return new Response(new Uint8Array(tier.buf), { headers })
}

/**
 * Who may pull the full-size original for this photo?
 *
 *   · the organiser, always;
 *   · a viewer of the album this photo belongs to — and only that album.
 *
 * A photo with no album has no share link, so nobody but the admin can reach
 * it. That is deliberate: "shared the album" must not imply "published
 * everything else in the trip".
 */
async function mayDownloadOriginal(photo: { trip_id: string; album_id: string | null }): Promise<boolean> {
  if (await isAdmin()) return true
  if (!photo.album_id) return false

  const album = await queryOne<{ share_slug: string }>(
    'select share_slug from album where id = $1 and trip_id = $2',
    [photo.album_id, photo.trip_id],
  )
  if (!album) return false

  const share = await openShare(album.share_slug)
  return share.kind === 'ok' && share.scope.albumId === photo.album_id
}

export const dynamic = 'force-dynamic'
