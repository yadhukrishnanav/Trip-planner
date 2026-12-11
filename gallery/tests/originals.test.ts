/**
 * The two guarantees that make "Telegram is the archive" true rather than a
 * slogan:
 *
 *   1. delete removes the row, the Telegram message and the derivatives — and a
 *      replay cannot bring any of it back;
 *   2. publishing generates web copies for exactly one album, costs one original
 *      fetch per photo, and is safe to re-run.
 *
 * Both talk to real Postgres. The Telegram and storage calls are injected, which
 * is the same seam ingest already uses — nothing here needs a bot API server.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'

const DIR = path.join(os.tmpdir(), `trip-originals-${globalThis.process.pid}`)
process.env.DEMO_PGLITE = '1'
process.env.DEMO_PGDIR = DIR
process.env.LOCAL_STORAGE_DIR = path.join(DIR, 'storage')

let db: typeof import('@/lib/db')
let admin: typeof import('@/lib/photos-admin')
let publish: typeof import('@/lib/publish')
let storage: typeof import('@/lib/storage')

let tripId = ''
let albumId = ''

const CHAT = '-1001234567890'

async function photo(opts: { album?: string | null; name: string; messageId: number }) {
  const id = crypto.randomUUID()
  await db.query(
    `insert into photo (id, trip_id, chat_id, album_id, message_id, file_unique_id, file_id,
                        taken_at, width, height, web_key, thumb_key)
     values ($1,$2,$3,$4,$5,$6,$7, now(), 600, 400, '', $8)`,
    [id, tripId, CHAT, opts.album ?? null, String(opts.messageId), `u-${opts.name}`, `f-${opts.name}`, `thumb/${opts.name}.jpg`],
  )
  await storage.putObject(`thumb/${opts.name}.jpg`, Buffer.from('thumb-bytes'))
  return id
}

beforeAll(async () => {
  db = await import('@/lib/db')
  admin = await import('@/lib/photos-admin')
  publish = await import('@/lib/publish')
  storage = await import('@/lib/storage')

  for (const file of (await fs.readdir(path.join(process.cwd(), 'migrations'))).filter((f) => f.endsWith('.sql')).sort()) {
    const sql = await fs.readFile(path.join(process.cwd(), 'migrations', file), 'utf8')
    await db.transaction(async (c) => {
      await c.exec(sql)
    })
  }
}, 90_000)

beforeEach(async () => {
  await db.query('delete from album')
  await db.query('delete from photo')
  await db.query('delete from trip')
  const trip = await db.queryOne<{ id: string }>(
    `insert into trip (slug, title, chat_id, time_zone) values ('goa','Goa',$1,'Asia/Kolkata') returning id`,
    [CHAT],
  )
  tripId = trip!.id
  const album = await db.queryOne<{ id: string }>(
    `insert into album (trip_id, title, share_slug) values ($1,'Beach days','beachdays') returning id`,
    [tripId],
  )
  albumId = album!.id
})

afterAll(async () => {
  await db.closeDb()
  await fs.rm(DIR, { recursive: true, force: true }).catch(() => {})
})

describe('deleting a photo', () => {
  it('tombstones the row, removes the message and the objects', async () => {
    const id = await photo({ name: 'a', messageId: 1 })
    const sent: Array<[string | number, string]> = []
    const removed: string[] = []

    const outcome = await admin.deletePhotos([id], {
      removeMessage: async (chat, msg) => {
        sent.push([chat, msg])
        return { ok: true }
      },
      removeObject: async (key) => {
        removed.push(key)
      },
    })

    expect(outcome.tombstoned).toBe(1)
    expect(outcome.messagesRemoved).toBe(1)
    expect(outcome.objectsRemoved).toBe(1)
    // The chat id is a bigint column: the driver may hand it back as either.
    expect(sent).toEqual([[Number(CHAT), '1']])
    expect(removed).toEqual(['thumb/a.jpg'])

    const row = await db.queryOne<{ tombstoned_at: Date | null; hidden: boolean }>(
      'select tombstoned_at, hidden from photo where id = $1',
      [id],
    )
    expect(row?.tombstoned_at).not.toBeNull()
    expect(row?.hidden).toBe(true)
  })

  it('keeps the tombstone even when the archive refuses', async () => {
    const id = await photo({ name: 'b', messageId: 2 })
    const outcome = await admin.deletePhotos([id], {
      removeMessage: async () => ({ ok: false, reason: 'bot is not an administrator' }),
      removeObject: async () => {},
    })

    // The row is dead regardless; the failure is reported, not swallowed.
    expect(outcome.tombstoned).toBe(1)
    expect(outcome.messagesRemoved).toBe(0)
    expect(outcome.warnings).toEqual([
      { photoId: id, step: 'archive', reason: 'bot is not an administrator' },
    ])
  })

  it('refuses to delete twice and does not lie about it', async () => {
    const id = await photo({ name: 'c', messageId: 3 })
    await admin.deletePhotos([id], { removeMessage: async () => ({ ok: true }), removeObject: async () => {} })
    const again = await admin.deletePhotos([id], { removeMessage: async () => ({ ok: true }), removeObject: async () => {} })
    expect(again.tombstoned).toBe(0)
  })

  it('reports a photo with no chat rather than leaving the post behind silently', async () => {
    const id = await photo({ name: 'd', messageId: 4 })
    await db.query('update photo set chat_id = null where id = $1', [id])
    const outcome = await admin.deletePhotos([id], { removeMessage: async () => ({ ok: true }), removeObject: async () => {} })
    expect(outcome.messagesRemoved).toBe(0)
    expect(outcome.warnings[0]?.step).toBe('archive')
  })

  it('hidden is not deleted: restore brings it back', async () => {
    const id = await photo({ name: 'e', messageId: 5 })
    await db.query('update photo set hidden = true where id = $1', [id])
    expect(await admin.restorePhotos([id])).toBe(1)
    const row = await db.queryOne<{ hidden: boolean; tombstoned_at: Date | null }>(
      'select hidden, tombstoned_at from photo where id = $1',
      [id],
    )
    expect(row?.hidden).toBe(false)
    expect(row?.tombstoned_at).toBeNull()
  })

  it('a tombstoned photo cannot be restored', async () => {
    const id = await photo({ name: 'f', messageId: 6 })
    await admin.deletePhotos([id], { removeMessage: async () => ({ ok: true }), removeObject: async () => {} })
    expect(await admin.restorePhotos([id])).toBe(0)
  })
})

describe('publishing an album', () => {
  it('generates a web copy per photo and is a no-op the second time', async () => {
    const a = await photo({ album: albumId, name: 'p1', messageId: 11 })
    const b = await photo({ album: albumId, name: 'p2', messageId: 12 })
    const fetched: string[] = []
    const original = await fs.readFile(path.join(process.cwd(), 'demo/raw/beach-1.jpg'))

    const first = await publish.publishAlbum(albumId, {
      readOriginal: async (file) => {
        fetched.push(file.file_id)
        return original
      },
    })

    expect(first.total).toBe(2)
    expect(first.generated).toBe(2)
    expect(fetched.sort()).toEqual(['f-p1', 'f-p2'].sort())

    const rows = await db.query<{ id: string; web_key: string }>('select id, web_key from photo order by id')
    expect(rows.every((r) => r.web_key.startsWith('web/'))).toBe(true)

    // The stored web copy is a real image, not an empty placeholder.
    const served = await storage.getObject(rows.find((r) => r.id === a)!.web_key)
    expect(served?.length ?? 0).toBeGreaterThan(1000)
    expect(rows.find((r) => r.id === b)!.web_key).toContain(b)

    const second = await publish.publishAlbum(albumId, {
      readOriginal: async () => {
        throw new Error('should not fetch again')
      },
    })
    expect(second.generated).toBe(0)
    expect(second.skipped).toBe(2)
  })

  it('publishes one album without touching another', async () => {
    const inAlbum = await photo({ album: albumId, name: 'q1', messageId: 21 })
    const loose = await photo({ album: null, name: 'q2', messageId: 22 })

    await publish.publishAlbum(albumId, {
      readOriginal: async () => fs.readFile(path.join(process.cwd(), 'demo/raw/beach-2.jpg')),
    })

    const rows = await db.query<{ id: string; web_key: string }>('select id, web_key from photo')
    expect(rows.find((r) => r.id === inAlbum)?.web_key).toMatch(/^web\//)
    // An uncategorised photo is not in a shareable album, so it costs nothing.
    expect(rows.find((r) => r.id === loose)?.web_key).toBe('')
  })

  it('does not publish hidden or deleted photos', async () => {
    const hidden = await photo({ album: albumId, name: 'r1', messageId: 31 })
    const gone = await photo({ album: albumId, name: 'r2', messageId: 32 })
    await db.query('update photo set hidden = true where id = $1', [hidden])
    await admin.deletePhotos([gone], { removeMessage: async () => ({ ok: true }), removeObject: async () => {} })

    const result = await publish.publishAlbum(albumId, {
      readOriginal: async () => fs.readFile(path.join(process.cwd(), 'demo/raw/beach-1.jpg')),
    })
    expect(result.total).toBe(0)
  })

  it('one unreachable original does not strand the album, and a retry fills the gap', async () => {
    await photo({ album: albumId, name: 's1', messageId: 41 })
    await photo({ album: albumId, name: 's2', messageId: 42 })
    let calls = 0

    const first = await publish.publishAlbum(albumId, {
      readOriginal: async () => {
        calls += 1
        if (calls === 1) throw new Error('file reference expired')
        return fs.readFile(path.join(process.cwd(), 'demo/raw/beach-1.jpg'))
      },
    })
    expect(first.generated).toBe(1)
    expect(first.failed).toHaveLength(1)

    const retry = await publish.publishAlbum(albumId, {
      readOriginal: async () => fs.readFile(path.join(process.cwd(), 'demo/raw/beach-1.jpg')),
    })
    expect(retry.generated).toBe(1)

    const state = await admin.albumPublishState(albumId)
    expect(state).toEqual({ total: 2, published: 2 })
  })
})

describe('ingest meets tombstones', () => {
  it('a re-post of a deleted file does not resurrect it', async () => {
    const id = await photo({ name: 't1', messageId: 51 })
    await admin.deletePhotos([id], { removeMessage: async () => ({ ok: true }), removeObject: async () => {} })

    const found = await db.queryOne<{ id: string; tombstoned_at: Date | null }>(
      'select id, tombstoned_at from photo where file_unique_id = $1',
      ['u-t1'],
    )
    // This is the query ingest runs first: it must see the tombstone and skip.
    expect(found?.id).toBe(id)
    expect(found?.tombstoned_at).not.toBeNull()
  })
})

describe('shared database, separate schemas', () => {
  it('the app owns trip_album and cannot collide with a public."Photo"', async () => {
    // This database is shared with the studio app, whose Prisma models live in
    // `public` and include their own "Photo" and "Album". The app must resolve
    // its unqualified names inside its own schema, or two products in one
    // database would read each other's rows.
    const { PGlite } = await import('@electric-sql/pglite')
    const instance = new PGlite()
    await instance.exec(`create table public."Photo" (id uuid primary key default gen_random_uuid(), note text)`)
    await instance.exec(`insert into public."Photo" (note) values ('studio')`)
    await instance.exec('create schema trip_album')
    await instance.exec('set search_path to trip_album, public')
    for (const file of (await fs.readdir(path.join(process.cwd(), 'migrations'))).filter((f) => f.endsWith('.sql')).sort()) {
      await instance.exec(await fs.readFile(path.join(process.cwd(), 'migrations', file), 'utf8'))
    }

    const schemas = await instance.query<{ s: string; n: string }>(
      `select table_schema as s, count(*) as n from information_schema.tables
        where table_schema in ('public','trip_album') group by 1 order by 1`,
    )
    // PGlite returns counts as numbers, pg as strings. Compare numerically.
    expect(Number(schemas.rows.find((r) => r.s === 'trip_album')?.n)).toBe(12)

    // Unqualified `photo` is OURS; studio's quoted table is untouched.
    const ours = await instance.query<{ t: string | null }>('select to_regclass($1)::text as t', ['photo'])
    expect(ours.rows[0]?.t).toBe('photo')
    const theirs = await instance.query<{ t: string | null }>('select to_regclass($1)::text as t', ['public."Photo"'])
    expect(theirs.rows[0]?.t).toBe('"Photo"')
    const studioRows = await instance.query<{ n: string }>('select count(*) as n from public."Photo"')
    expect(Number(studioRows.rows[0]?.n)).toBe(1)

    await instance.close()
  }, 90_000)
})
