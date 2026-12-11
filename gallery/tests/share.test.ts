/**
 * The share-link isolation guarantee.
 *
 * A recipient of /s/<slug> must be able to see the photos in that album and
 * nothing else — not by paginating, not by guessing ids, not by hitting the API.
 * These run against real Postgres because the isolation is enforced by a SQL
 * predicate on album_id; asserting it against a mock would prove nothing.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'

const PG_DIR = path.join(os.tmpdir(), `trip-share-test-${globalThis.process.pid}`)
process.env.DEMO_PGLITE = '1'
process.env.DEMO_PGDIR = PG_DIR
process.env.LOCAL_STORAGE_DIR = path.join(os.tmpdir(), `trip-share-storage-${globalThis.process.pid}`)

let db: typeof import('@/lib/db')
let album: typeof import('@/lib/album')
let auth: typeof import('@/lib/auth')
let share: typeof import('@/lib/share')
let tripId = ''
let albumId = ''
const shareSlug = 'beachdays'
let insideIds: string[] = []
let outsideIds: string[] = []

/** Insert a photo row directly: this test is about reads, not ingest. */
async function photo(id: string, takenAt: string, albumRef: string | null) {
  await db.query(
    `insert into photo (id, trip_id, album_id, message_id, file_unique_id, file_id, taken_at, width, height, web_key, thumb_key)
     values ($1,$2,$3,$4,$5,$6,$7,600,400,'w','t')`,
    [id, tripId, albumRef, String(Math.floor(Math.random() * 1e6)), `u-${id}`, `f-${id}`, new Date(takenAt)],
  )
}

beforeAll(async () => {
  db = await import('@/lib/db')
  album = await import('@/lib/album')
  auth = await import('@/lib/auth')
  share = await import('@/lib/share')

  const migrations = path.join(globalThis.process.cwd(), 'migrations')
  for (const file of (await fs.readdir(migrations)).filter((f) => f.endsWith('.sql')).sort()) {
    const sql = await fs.readFile(path.join(migrations, file), 'utf8')
    await db.transaction(async (c) => {
      await c.exec(sql)
    })
  }
}, 90_000)

beforeEach(async () => {
  await db.query('delete from album_session')
  await db.query('delete from album')
  await db.query('delete from photo')
  await db.query('delete from trip')

  const trip = await db.queryOne<{ id: string }>(
    `insert into trip (slug, title, chat_id, time_zone) values ('goa','Goa',100,'Asia/Kolkata') returning id`,
  )
  tripId = trip!.id

  const row = await db.queryOne<{ id: string }>(
    `insert into album (trip_id, title, share_slug, is_public)
     values ($1,'Beach days',$2,true) returning id`,
    [tripId, shareSlug],
  )
  albumId = row!.id

  insideIds = []
  outsideIds = []
  // Interleaved capture times: the album spans both days, so any "sort by date
  // then slice" bug would drag in photos from the rest of the trip.
  for (let i = 0; i < 5; i++) {
    const id = crypto.randomUUID()
    insideIds.push(id)
    await photo(id, `2026-11-0${7 + (i % 2)}T0${5 + i}:00:00Z`, albumId)
  }
  for (let i = 0; i < 7; i++) {
    const id = crypto.randomUUID()
    outsideIds.push(id)
    await photo(id, `2026-11-0${7 + (i % 2)}T1${i % 10}:30:00Z`, null)
  }
})

afterAll(async () => {
  await db.closeDb()
  await fs.rm(PG_DIR, { recursive: true, force: true }).catch(() => {})
})

describe('share link isolation', () => {
  it('returns only the album’s photos, never the rest of the trip', async () => {
    const page = await album.loadSharedAlbum(shareSlug)
    expect(page).not.toBeNull()
    const ids = page!.photos.map((p) => p.id).sort()
    expect(ids).toEqual([...insideIds].sort())
    expect(ids.some((id) => outsideIds.includes(id))).toBe(false)
    expect(page!.totals.photos).toBe(insideIds.length)
  })

  it('keeps the isolation while paginating', async () => {
    // Page through in small windows; the union must still be exactly the album.
    const seen: string[] = []
    let cursor: string | null = null
    for (let guard = 0; guard < 10; guard++) {
      const page = await album.loadPhotos({ tripId, albumId, cursor, limit: 2 })
      seen.push(...page.photos.map((p) => p.id))
      cursor = page.nextCursor
      if (!cursor) break
    }
    expect(seen.sort()).toEqual([...insideIds].sort())
    expect(seen.some((id) => outsideIds.includes(id))).toBe(false)
  })

  it('orders by capture time, not by insertion', async () => {
    const page = await album.loadSharedAlbum(shareSlug)
    const times = page!.photos.map((p) => new Date(p.takenAt).getTime())
    expect(times).toEqual([...times].sort((a, b) => a - b))
  })

  it('disappears entirely when the link is switched off', async () => {
    await db.query('update album set is_public = false where id = $1', [albumId])
    expect(await album.loadSharedAlbum(shareSlug)).toBeNull()
  })

  it('disappears when the link expires', async () => {
    await db.query('update album set expires_at = now() - interval \'1 hour\' where id = $1', [albumId])
    expect(await album.loadSharedAlbum(shareSlug)).toBeNull()
  })

  it('scopes pagination from the album row, not from the first photo', async () => {
    // Regression: an empty album has no photos[0] to read an id from, and the
    // old code fell back to `undefined` — i.e. the whole trip.
    const empty = await db.queryOne<{ id: string }>(
      `insert into album (trip_id, title, share_slug, is_public) values ($1,'Empty','empty-one',true) returning id`,
      [tripId],
    )
    const result = await share.openShare('empty-one')
    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    expect(result.scope.albumId).toBe(empty!.id)
    const page = await album.loadPhotos({ tripId, albumId: result.scope.albumId, cursor: null, limit: 50 })
    expect(page.photos).toHaveLength(0)
  })

  it('reports the scope the API needs for a live album', async () => {
    const result = await share.openShare(shareSlug)
    if (result.kind !== 'ok') throw new Error(`expected ok, got ${result.kind}`)
    expect(result.scope).toEqual({ albumId, shareSlug, passphraseProtected: false })
  })

  it('cannot be reached by guessing a different slug', async () => {
    expect(await album.loadSharedAlbum('not-a-real-slug')).toBeNull()
  })

  it('still loads for the admin after the link is disabled', async () => {
    await db.query('update album set is_public = false where id = $1', [albumId])
    const adminView = await album.loadAlbumById(albumId)
    expect(adminView?.photos.length).toBe(insideIds.length)
  })
})

describe('passphrase sessions', () => {
  it('the cookie path reaches both the page and its API', async () => {
    // Regression: path=/s/<slug> kept the session off /api/s/<slug>, so a locked
    // album could never paginate past its first page.
    const { SHARE_COOKIE_PATH, shareCookieName } = await import('@/lib/auth')
    expect(SHARE_COOKIE_PATH).toBe('/')
    expect(shareCookieName('beachdays')).not.toBe(shareCookieName('sunsets26'))
  })

  it('a session for one album does not unlock another', async () => {
    const other = await db.queryOne<{ id: string }>(
      `insert into album (trip_id, title, share_slug, is_public, passphrase_hash)
       values ($1,'Sunsets','sunsets','true',$2) returning id`,
      [tripId, await auth.hashPassphrase('vagator')],
    )
    const session = await auth.createShareSession(albumId)
    expect(await auth.hasShareSession(albumId, session.token)).toBe(true)
    // scoped by album id: the token is meaningless on the other album
    expect(await auth.hasShareSession(other!.id, session.token)).toBe(false)
  })

  it('expired sessions are rejected', async () => {
    const session = await auth.createShareSession(albumId)
    await db.query("update album_session set expires_at = now() - interval '1 minute'")
    expect(await auth.hasShareSession(albumId, session.token)).toBe(false)
  })

  it('accepts the right passphrase and rejects the wrong one', async () => {
    const stored = await auth.hashPassphrase('vagator')
    expect(await auth.verifyPassphrase('vagator', stored)).toBe(true)
    expect(await auth.verifyPassphrase('vagator ', stored)).toBe(false)
    expect(await auth.verifyPassphrase('', stored)).toBe(false)
  })

  it('stores only a hash of the session token', async () => {
    const session = await auth.createShareSession(albumId)
    const rows = await db.query<{ token_hash: string }>('select token_hash from album_session')
    expect(rows).toHaveLength(1)
    expect(rows[0]?.token_hash).not.toBe(session.token)
    expect(rows[0]?.token_hash).toHaveLength(64)
  })
})
