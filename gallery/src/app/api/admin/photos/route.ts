import { requireAdmin } from '@/lib/admin'
import { loadPhotos, ownedPhotoIds } from '@/lib/album'
import { restorePhotos, deletePhotos } from '@/lib/photos-admin'
import { query, queryOne } from '@/lib/db'

/**
 * GET /api/admin/photos?tripId=&albumId=&cursor=&limit=
 *
 * The admin grid. `albumId` may be the literal string "none" to list the
 * uncategorised backlog, which is the screen the organiser actually uses most.
 */
export async function GET(req: Request) {
  const denied = await requireAdmin()
  if (denied) return denied

  const url = new URL(req.url)
  const tripId = url.searchParams.get('tripId') ?? ''
  if (!/^[0-9a-f-]{36}$/i.test(tripId)) {
    return Response.json({ error: 'tripId is required.' }, { status: 400 })
  }

  const albumParam = url.searchParams.get('albumId')
  const cursor = url.searchParams.get('cursor')
  const limit = Math.min(Number(url.searchParams.get('limit') ?? 60) || 60, 120)

  if (url.searchParams.get('view') === 'hidden') {
    const { photos, nextCursor } = await loadPhotos({ tripId, hiddenOnly: true, cursor, limit })
    return Response.json({ photos, nextCursor })
  }

  if (albumParam === 'none') {
    // Filtered in SQL: dropping rows after LIMIT would page past the backlog.
    const { photos, nextCursor } = await loadPhotos({ tripId, uncategorised: true, cursor, limit })
    return Response.json({ photos, nextCursor })
  }

  const { photos, nextCursor } = await loadPhotos({
    tripId,
    albumId: albumParam || null,
    cursor,
    limit,
  })
  return Response.json({ photos, nextCursor })
}

/**
 * POST /api/admin/photos { action: 'assign' | 'unassign' | 'hide' | 'unhide' | 'delete', ids: [], albumId?, tripId }
 *
 * Every action is a whitelisted verb, never arbitrary SQL, and every id is
 * checked against the trip that owns it, so an id from another trip cannot be
 * edited even by a signed-in admin.
 */
export async function POST(req: Request) {
  const denied = await requireAdmin()
  if (denied) return denied

  let body: { action?: unknown; ids?: unknown; albumId?: unknown; tripId?: unknown }
  try {
    body = await req.json()
  } catch {
    return Response.json({ error: 'Invalid request.' }, { status: 400 })
  }

  const ids = Array.isArray(body.ids)
    ? body.ids.filter((id): id is string => typeof id === 'string' && /^[0-9a-f-]{36}$/i.test(id)).slice(0, 500)
    : []
  if (!ids.length) return Response.json({ error: 'No photos selected.' }, { status: 400 })

  const tripId = typeof body.tripId === 'string' ? body.tripId : ''
  if (!/^[0-9a-f-]{36}$/i.test(tripId)) {
    return Response.json({ error: 'tripId is required.' }, { status: 400 })
  }
  const owned = await ownedPhotoIds(tripId, ids)
  if (!owned.length) return Response.json({ error: 'No matching photos in this trip.' }, { status: 404 })

  switch (body.action) {
    case 'assign': {
      const albumId = typeof body.albumId === 'string' ? body.albumId : ''
      const album = await queryOne<{ id: string }>('select id from album where id = $1 and trip_id = $2', [
        albumId,
        tripId,
      ])
      if (!album) return Response.json({ error: 'Album not found.' }, { status: 404 })
      const rows = await query(
        'update photo set album_id = $1 where id = any($2::uuid[]) returning id',
        [albumId, owned],
      )
      return Response.json({ ok: true, changed: rows.length })
    }

    case 'unassign': {
      const rows = await query('update photo set album_id = null where id = any($1::uuid[]) returning id', [owned])
      return Response.json({ ok: true, changed: rows.length })
    }

    case 'hide': {
      const rows = await query('update photo set hidden = true where id = any($1::uuid[]) returning id', [owned])
      return Response.json({ ok: true, changed: rows.length })
    }

    case 'unhide': {
      const changed = await restorePhotos(owned)
      return Response.json({ ok: true, changed })
    }

    case 'delete': {
      // Permanent, and it reaches all three places: the row (tombstone), the
      // Telegram message (the archive), and the derivatives (storage). Soft
      // delete alone would leave the file one `file_id` away forever.
      const outcome = await deletePhotos(owned)
      return Response.json({
        ok: true,
        changed: outcome.tombstoned,
        archived: outcome.messagesRemoved,
        objectsRemoved: outcome.objectsRemoved,
        // Reported, not thrown: a bot that lost its admin rights in the archive
        // chat is worth knowing about, but the deletion itself succeeded.
        warnings: outcome.warnings,
      })
    }

    default:
      return Response.json({ error: 'Unknown action.' }, { status: 400 })
  }
}
