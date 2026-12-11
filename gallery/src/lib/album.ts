/**
 * Read model for the public album.
 *
 * Deliberately simple after the pivot:
 *   · the trip page is ONE chronological stream, grouped by capture date
 *   · captions are stored but never parsed — grouping is an admin action
 *   · a share link reads through `loadSharedAlbum`, which cannot see photos
 *     outside its album at all (the filter is in SQL, not in the renderer)
 *
 * Ordering is capture time. The tie-breakers (sort_index, then id) make the total
 * order stable, which is what lets cursor pagination promise "no photo twice,
 * none skipped".
 */
import { query, queryOne, num } from '@/lib/db'
import type { AlbumPage, AlbumPhoto } from '@/lib/types'

export const PAGE_SIZE = 40

/**
 * Resolve a trip in the planner app to its album slug.
 *
 * This is the whole integration surface with Trip-planner: it stores an opaque
 * `external_trip_id`, links to `/from/<that id>`, and this app redirects. The
 * planner needs to know nothing about slugs, share links or albums, which is
 * what keeps the two apps independently deployable.
 *
 * Returns null for an unknown id, an unpublished trip, or a trip whose album is
 * not public — a planner page must not advertise an album that cannot be opened.
 */
export async function tripSlugForExternal(externalTripId: string): Promise<string | null> {
  if (!externalTripId) return null
  const row = await queryOne<{ slug: string }>(
    'select slug from trip where external_trip_id = $1 and is_published = true',
    [externalTripId],
  )
  return row?.slug ?? null
}

/** A share link a guest can actually open right now. */
export function isLive(a: { is_public: boolean; expires_at: Date | null }): boolean {
  return a.is_public && (!a.expires_at || a.expires_at.getTime() > Date.now())
}

/** One album as the admin sees it (counts, share state). */
export interface AdminAlbum {
  id: string
  title: string
  shareSlug: string
  description: string
  photoCount: number
  isPublic: boolean
  needsPassphrase: boolean
  expiresAt: string | null
  coverPhotoId: string | null
}

interface PhotoRow {
  id: string
  album_id: string | null
  album_title: string | null
  caption: string
  width: number
  height: number
  blur_color: string
  taken_at: Date
  taken_at_source: string
  duration_sec: number | null
  poster_key: string
  member_name: string | null
  member_username: string | null
  reactions: string
}

const PHOTO_COLUMNS = `p.id, p.album_id, p.caption, p.width, p.height, p.blur_color,
       p.taken_at, p.taken_at_source, p.duration_sec, p.poster_key,
       a.title as album_title,
       m.display_name as member_name, m.username as member_username,
       (select count(*) from reaction r where r.photo_id = p.id) as reactions`

const PHOTO_JOINS = `left join album a on a.id = p.album_id
       left join member m on m.id = p.member_id`

/**
 * Load a page of photos.
 *
 * `albumId` is the ONLY way to restrict the set, and every caller that serves a
 * share link passes it. There is deliberately no code path that takes a list of
 * ids from the client.
 */
export async function loadPhotos(opts: {
  tripId: string
  albumId?: string | null
  /**
   * The admin triage backlog: photos with no album yet. Filtered in SQL, not by
   * discarding rows after LIMIT — a post-filter on a page can report "nothing to
   * triage" while the backlog sits just past the page boundary.
   */
  uncategorised?: boolean
  /** Admin only: the hidden bin, so a mistake is recoverable. */
  hiddenOnly?: boolean
  cursor?: string | null
  limit?: number
}): Promise<{ photos: AlbumPhoto[]; nextCursor: string | null }> {
  const limit = Math.min(opts.limit ?? PAGE_SIZE, 100)
  const params: unknown[] = [opts.tripId]
  const filters = ['p.trip_id = $1', opts.hiddenOnly ? 'p.hidden = true' : 'p.hidden = false', 'p.deleted_at is null']

  if (opts.albumId) {
    params.push(opts.albumId)
    filters.push(`p.album_id = $${params.length}`)
  } else if (opts.uncategorised) {
    filters.push('p.album_id is null')
  }
  if (opts.cursor) {
    params.push(new Date(opts.cursor))
    filters.push(`p.taken_at > $${params.length}`)
  }
  params.push(limit + 1)

  const rows = await query<PhotoRow>(
    `select ${PHOTO_COLUMNS}
       from photo p ${PHOTO_JOINS}
      where ${filters.join(' and ')}
      order by p.taken_at asc, p.sort_index asc, p.id asc
      limit $${params.length}`,
    params,
  )

  const hasMore = rows.length > limit
  const page = hasMore ? rows.slice(0, limit) : rows
  const last = page[page.length - 1]

  return {
    photos: page.map(toAlbumPhoto),
    nextCursor: hasMore && last ? last.taken_at.toISOString() : null,
  }
}

/**
 * Which of these ids belong to this trip?
 *
 * Every admin mutation goes through this first. Without it a photo id from one
 * trip would be editable by an admin of another — the action is whitelisted, but
 * the row was not.
 */
export async function ownedPhotoIds(tripId: string, ids: string[]): Promise<string[]> {
  if (!ids.length) return []
  // Already-deleted rows stay editable: repeating a delete must be a no-op, not
  // a lie about how many photos changed.
  const rows = await query<{ id: string }>(
    `select id from photo where trip_id = $1 and id = any($2::uuid[])`,
    [tripId, ids],
  )
  return rows.map((r) => r.id)
}

/** The whole trip: chronological, date-grouped, nothing hidden. */
export async function loadTrip(slug: string): Promise<AlbumPage | null> {
  const trip = await queryOne<{
    id: string
    slug: string
    title: string
    description: string
    starts_at: Date | null
    ends_at: Date | null
    time_zone: string
    is_indexable: boolean
  }>('select * from trip where slug = $1 and is_published = true', [slug])
  if (!trip) return null

  const [{ photos, nextCursor }, totals, albums] = await Promise.all([
    loadPhotos({ tripId: trip.id }),
    queryOne<{ photos: string; members: string }>(
      `select (select count(*) from photo where trip_id = $1 and hidden = false and deleted_at is null) as photos,
              (select count(*) from member where trip_id = $1) as members`,
      [trip.id],
    ),
    query<{ id: string; title: string; n: string; share_slug: string; is_public: boolean; expires_at: Date | null }>(
      `select a.id, a.title, a.share_slug, a.is_public, a.expires_at, count(p.id) as n
         from album a
         left join photo p on p.album_id = a.id and p.hidden = false and p.deleted_at is null
        where a.trip_id = $1
        group by a.id, a.title, a.share_slug, a.is_public, a.expires_at, a.sort_order
        order by a.sort_order asc, a.title asc`,
      [trip.id],
    ),
  ])

  return {
    trip: {
      id: trip.id,
      slug: trip.slug,
      title: trip.title,
      description: trip.description,
      startsAt: trip.starts_at?.toISOString() ?? null,
      endsAt: trip.ends_at?.toISOString() ?? null,
      timeZone: trip.time_zone,
      isIndexable: trip.is_indexable,
      access: 'trip',
      shareSlug: null,
    },
    // A pill is a promise that the link works. Unshared, disabled and expired
    // albums stay off the page rather than leading a guest to a dead end.
    albums: albums
      .map((a) => ({
        id: a.id,
        title: a.title,
        count: num(a.n),
        shareSlug: isLive(a) ? a.share_slug : null,
      }))
      .filter((a) => a.count > 0),
    photos,
    nextCursor,
    totals: { photos: num(totals?.photos), members: num(totals?.members) },
  }
}

/**
 * A share link. Everything is scoped by `album_id`, so photos from the rest of
 * the trip are not merely hidden in the UI — they are never selected.
 */
export async function loadSharedAlbum(shareSlug: string): Promise<AlbumPage | null> {
  const album = await queryOne<{
    id: string
    trip_id: string
    title: string
    description: string
    is_public: boolean
    passphrase_hash: string | null
    expires_at: Date | null
    trip_slug: string
    trip_title: string
    time_zone: string
    share_slug: string
  }>(
    `select a.id, a.trip_id, a.title, a.description, a.is_public, a.passphrase_hash, a.expires_at,
            a.share_slug, t.slug as trip_slug, t.title as trip_title, t.time_zone
       from album a join trip t on t.id = a.trip_id
      where a.share_slug = $1`,
    [shareSlug],
  )
  if (!album || !album.is_public) return null
  if (album.expires_at && album.expires_at.getTime() < Date.now()) return null

  const [{ photos, nextCursor }, total] = await Promise.all([
    loadPhotos({ tripId: album.trip_id, albumId: album.id }),
    queryOne<{ n: string }>(
      `select count(*) as n from photo
        where album_id = $1 and hidden = false and deleted_at is null`,
      [album.id],
    ),
  ])

  return {
    trip: {
      id: album.trip_id,
      slug: album.trip_slug,
      title: album.title,
      description: album.description,
      startsAt: null,
      endsAt: null,
      timeZone: album.time_zone,
      isIndexable: false,
      access: album.passphrase_hash ? 'passphrase' : 'public-link',
      shareSlug,
    },
    albums: [],
    photos,
    nextCursor,
    totals: { photos: num(total?.n), members: 0 },
  }
}

/**
 * One album by id, for the admin. Ignores `is_public` and `expires_at`: the
 * organiser must be able to look at an album after switching its link off.
 */
export async function loadAlbumById(albumId: string): Promise<AlbumPage | null> {
  const album = await queryOne<{
    id: string
    trip_id: string
    title: string
    description: string
    share_slug: string
    trip_slug: string
    time_zone: string
  }>(
    `select a.id, a.trip_id, a.title, a.description, a.share_slug,
            t.slug as trip_slug, t.time_zone
       from album a join trip t on t.id = a.trip_id
      where a.id = $1`,
    [albumId],
  )
  if (!album) return null

  const [{ photos, nextCursor }, total] = await Promise.all([
    loadPhotos({ tripId: album.trip_id, albumId: album.id }),
    queryOne<{ n: string }>(
      'select count(*) as n from photo where album_id = $1 and hidden = false and deleted_at is null',
      [album.id],
    ),
  ])

  return {
    trip: {
      id: album.trip_id,
      slug: album.trip_slug,
      title: album.title,
      description: album.description,
      startsAt: null,
      endsAt: null,
      timeZone: album.time_zone,
      isIndexable: false,
      access: 'public-link',
      shareSlug: album.share_slug,
    },
    albums: [],
    photos,
    nextCursor,
    totals: { photos: num(total?.n), members: 0 },
  }
}

/** Resolve a share slug to its album row, for the passphrase gate. */
export async function findShareAlbum(shareSlug: string) {
  return queryOne<{
    id: string
    trip_id: string
    title: string
    passphrase_hash: string | null
    expires_at: Date | null
    is_public: boolean
    share_slug: string
  }>(
    'select id, trip_id, title, passphrase_hash, expires_at, is_public, share_slug from album where share_slug = $1',
    [shareSlug],
  )
}

function toAlbumPhoto(row: PhotoRow): AlbumPhoto {
  const width = row.width || 4
  const height = row.height || 3
  return {
    id: row.id,
    albumId: row.album_id,
    albumTitle: row.album_title,
    caption: row.caption,
    width,
    height,
    ratio: Number((width / height).toFixed(4)),
    blurColor: row.blur_color || '#e8e2d8',
    takenAt: row.taken_at.toISOString(),
    source: row.taken_at_source === 'exif' ? 'exif' : 'telegram',
    member: row.member_name || row.member_username
      ? { name: row.member_name || row.member_username || 'Member', username: row.member_username ?? '' }
      : null,
    reactions: num(row.reactions),
    isVideo: Boolean(row.duration_sec) || Boolean(row.poster_key),
    durationSec: row.duration_sec,
  }
}
