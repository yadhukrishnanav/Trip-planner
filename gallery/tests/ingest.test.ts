/**
 * The acceptance gate for the ingest phase: replaying the same webhook, or
 * re-delivering the same message, must never create a second photo.
 *
 * This runs against real Postgres (PGlite) with the real migrations, because the
 * guarantee is a database constraint — mocking it would test nothing.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import sharp from 'sharp'

const PG_DIR = path.join(os.tmpdir(), `trip-test-${process.pid}`)
process.env.DEMO_PGLITE = '1'
process.env.DEMO_PGDIR = PG_DIR
process.env.LOCAL_STORAGE_DIR = path.join(os.tmpdir(), `trip-test-storage-${process.pid}`)

let db: typeof import('@/lib/db')
let ingest: typeof import('@/ingest/process')
let jpeg: Buffer
const chatId = 100n

/** A real 800x600 JPEG with EXIF DateTimeOriginal, so the pipeline has honest input. */
async function makeJpeg(): Promise<Buffer> {
  return sharp({
    create: { width: 800, height: 600, channels: 3, background: { r: 120, g: 90, b: 70 } },
  })
    .withExif({ IFD0: {}, IFD2: { DateTimeOriginal: '2026:11:07 06:42:11' } } as never)
    .jpeg({ quality: 80 })
    .toBuffer()
}

function message(overrides: Record<string, unknown> = {}) {
  return {
    update_id: 1,
    message: {
      message_id: 501,
      date: 1_763_000_000,
      caption: '#beachday morning swim',
      chat: { id: Number(chatId), type: 'group', title: 'Goa 2026' },
      from: { id: 1001, is_bot: false, username: 'arjun', first_name: 'Arjun' },
      photo: [{ file_id: 'F1', file_unique_id: 'U1', width: 800, height: 600, file_size: jpeg.length }],
      ...overrides,
    },
  }
}

const reader = async () => jpeg
const opts = { readFile: reader, storeObjects: false }

beforeAll(async () => {
  db = await import('@/lib/db')
  ingest = await import('@/ingest/process')

  // Real migrations, same files production applies — executed through the same
  // helper scripts/migrate.ts uses, so this test cannot drift from the deploy.
  const migrations = path.join(globalThis.process.cwd(), 'migrations')
  for (const file of (await fs.readdir(migrations)).filter((f) => f.endsWith('.sql')).sort()) {
    const sql = await fs.readFile(path.join(migrations, file), 'utf8')
    await db.transaction(async (client) => {
      await client.exec(sql)
    })
  }

  jpeg = await makeJpeg()

  await db.query(
    `insert into trip (slug, title, chat_id, time_zone) values ('goa-2026','Goa 2026',$1,'Asia/Kolkata')`,
    [String(chatId)],
  )
}, 60_000)

beforeEach(async () => {
  await db.query('delete from photo')
  await db.query('delete from telegram_update')
  await db.query('delete from album')
})

afterAll(async () => {
  await db.closeDb()
  await fs.rm(PG_DIR, { recursive: true, force: true }).catch(() => {})
})

describe('idempotency', () => {
  it('records an update once and reports the replay as a duplicate', async () => {
    const update = message()
    const first = await ingest.recordUpdate(update as never)
    const replay = await ingest.recordUpdate(update as never)

    expect(first?.created).toBe(true)
    expect(replay?.created).toBe(false)

    const rows = await db.query('select id from telegram_update')
    expect(rows).toHaveLength(1)
  })

  it('never creates a second photo when the same webhook is replayed 25 times', async () => {
    const update = message()

    for (let i = 0; i < 25; i++) {
      const recorded = await ingest.recordUpdate(update as never)
      if (recorded?.created) {
        const [queued] = await db.query<{ id: string }>('select id from telegram_update')
        await ingest.processUpdate(queued!.id, opts)
      }
    }

    const photos = await db.query('select id from photo')
    expect(photos).toHaveLength(1)

    const updateRows = await db.query('select id from telegram_update')
    expect(updateRows).toHaveLength(1)
  })

  it('dedupes the same file delivered under a different message', async () => {
    // The same photo forwarded by a second member: new message, same file.
    await ingest.recordUpdate(message() as never)
    const [row] = await db.query<{ id: string }>('select id from telegram_update')
    await ingest.processUpdate(row!.id, opts)

    const forwarded = message({ message_id: 502 })
    forwarded.update_id = 2
    await ingest.recordUpdate(forwarded as never)
    const rows = await db.query<{ id: string }>('select id from telegram_update where status = $1', ['PENDING'])
    await ingest.processUpdate(rows[0]!.id, opts)

    const photos = await db.query('select id from photo')
    expect(photos).toHaveLength(1)
  })
})

describe('the pipeline itself', () => {
  it('stores capture time from EXIF in the trip timezone, not the upload time', async () => {
    await ingest.recordUpdate(message() as never)
    const [row] = await db.query<{ id: string }>('select id from telegram_update')
    await ingest.processUpdate(row!.id, opts)

    const [photo] = await db.query<{ taken_at: Date; taken_at_source: string; album_id: string | null }>(
      'select taken_at, taken_at_source, album_id from photo',
    )
    // 06:42:11 in Kolkata (UTC+5:30) is 01:12:11Z — not the message's upload date.
    expect(photo?.taken_at_source).toBe('exif')
    expect(photo?.taken_at.toISOString()).toBe('2026-11-07T01:12:11.000Z')
    // Grouping is an admin action now: nothing is categorised at ingest.
    expect(photo?.album_id).toBeNull()
  })

  it('never groups from captions, however they are written', async () => {
    // The pivot: captions are stored verbatim and otherwise ignored. If ingest
    // ever starts inventing albums again, this test fails.
    const captions = ['#beachday one', 'Beach day two', 'Beach day\nwith a story', 'no caption logic here']
    for (const [i, caption] of captions.entries()) {
      const update = message({
        message_id: 600 + i,
        caption,
        // distinct files: the same bytes would (correctly) dedupe to one photo
        photo: [{ file_id: `F6${i}`, file_unique_id: `U6${i}`, width: 800, height: 600 }],
      })
      update.update_id = 100 + i
      await ingest.recordUpdate(update as never)
      const rows = await db.query<{ id: string }>(
        "select id from telegram_update where status = 'PENDING' order by update_id",
      )
      for (const row of rows) await ingest.processUpdate(row.id, opts)
    }

    const photos = await db.query<{ album_id: string | null; caption: string }>(
      'select album_id, caption from photo order by message_id',
    )
    expect(photos).toHaveLength(captions.length)
    expect(photos.every((p) => p.album_id === null)).toBe(true)
    // ...but the caption itself is kept, for the admin to read in the lightbox.
    expect(photos.map((p) => p.caption)).toEqual(captions)
  })

  it('skips a group that is not connected to any trip', async () => {
    const stranger = message({ chat: { id: 999, type: 'group' } })
    stranger.update_id = 77
    await ingest.recordUpdate(stranger as never)
    const [row] = await db.query<{ id: string }>('select id from telegram_update')
    const result = await ingest.processUpdate(row!.id, opts)

    expect(result.status).toBe('skipped')
    const photos = await db.query('select id from photo')
    expect(photos).toHaveLength(0)
  })
})
