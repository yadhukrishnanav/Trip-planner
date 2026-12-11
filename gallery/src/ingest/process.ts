/**
 * The ingest worker: turns a queued Telegram update into a photo row.
 *
 * Properties that matter (../docs/trip-album-spec.md §5):
 *  · Idempotent by construction — telegram_update.update_id and
 *    photo.file_unique_id are unique, so replaying a webhook or re-delivering a
 *    message is a no-op rather than a duplicate photo.
 *  · Batch-aware — a 10-photo album arrives as 10 updates sharing one
 *    media_group_id; we debounce briefly so ordering within the group is stable.
 *  · The original is never re-encoded and never stored by us. Derivatives only.
 */
import { query, queryOne, transaction, type DbClient } from '@/lib/db'
import {
  classify, displayName, downloadFile,
  type TgFile, type TgMessage, type TgUpdate,
} from '@/lib/telegram'
import { makeThumb, videoPoster } from '@/lib/images'
import { readCaptureTime } from '@/lib/exif'
import { putObject } from '@/lib/storage'
import { revalidateTrip, reply } from '@/lib/notify'

export const BATCH_DEBOUNCE_MS = 1_500

export function messageFromUpdate(update: TgUpdate): { kind: string; message: TgMessage } | null {
  if (update.message) return { kind: 'message', message: update.message }
  if (update.edited_message) return { kind: 'edited_message', message: update.edited_message }
  if (update.channel_post) return { kind: 'channel_post', message: update.channel_post }
  if (update.edited_channel_post) return { kind: 'edited_channel_post', message: update.edited_channel_post }
  return null
}

/**
 * Record an update. Returns created=false when it was already seen — expected
 * traffic, not an error. The caller still answers 200 so Telegram stops
 * retrying.
 */
export async function recordUpdate(update: TgUpdate): Promise<{ created: boolean; chatId: bigint } | null> {
  const entry = messageFromUpdate(update)
  if (!entry) return null
  const { kind, message } = entry
  const chatId = BigInt(message.chat.id)

  const stored = await queryOne<{ id: string }>(
    `insert into telegram_update (update_id, kind, chat_id, message_id, media_group_id, payload)
     values ($1, $2, $3, $4, $5, $6::jsonb)
     on conflict do nothing
     returning id`,
    [
      String(update.update_id),
      kind,
      String(message.chat.id),
      String(message.message_id),
      message.media_group_id ?? null,
      JSON.stringify(update),
    ],
  )
  return { created: Boolean(stored), chatId }
}

export interface ProcessResult {
  status: 'done' | 'skipped' | 'retry' | 'missing'
  reason?: string
  photoId?: string
}

interface UpdateRow {
  id: string
  update_id: string
  status: string
  attempts: number
  chat_id: string
  message_id: string
  payload: TgUpdate
}

export interface ProcessDeps {
  /** injectable so the pipeline can be driven with local files in tests */
  readFile?: (file: TgFile) => Promise<Buffer>
  /** set true to skip the derivative upload step (tests, dry runs) */
  storeObjects?: boolean
}

export async function processUpdate(updateRowId: string, deps: ProcessDeps = {}): Promise<ProcessResult> {
  const row = await queryOne<UpdateRow>('select * from telegram_update where id = $1', [updateRowId])
  if (!row) return { status: 'missing', reason: 'row vanished' }
  if (!['PENDING', 'FAILED'].includes(row.status)) {
    return { status: 'skipped', reason: `already ${row.status}` }
  }

  const entry = messageFromUpdate(row.payload)
  if (!entry) return finish(row.id, 'SKIPPED', 'not a message')
  const { message } = entry

  const trip = await queryOne<{ id: string; slug: string; time_zone: string }>(
    'select id, slug, time_zone from trip where chat_id = $1',
    [row.chat_id],
  )
  if (!trip) {
    // Unknown group: say so once, politely. Silently eating photos is worse.
    await reply(message.chat.id, 'This group is not connected to a trip yet. Ask the organiser for the album link.')
    return finish(row.id, 'SKIPPED', 'no trip for chat')
  }

  const { kind, file } = classify(message)
  if (!file) return finish(row.id, 'SKIPPED', `no photo/video (${kind})`)

  // Already ingested — possibly by an update that raced us, or a re-post of a
  // file whose photo has since been deleted. Either way: no second row, and no
  // resurrection of a tombstone.
  const existing = await queryOne<{ id: string; tombstoned_at: Date | null }>(
    'select id, tombstoned_at from photo where file_unique_id = $1',
    [file.file_unique_id],
  )
  if (existing) {
    return finish(row.id, 'DONE', existing.tombstoned_at ? 'deleted earlier' : 'duplicate', existing.id)
  }

  try {
    const read = deps.readFile ?? downloadFile
    const buf = await read(file)
    // Grouping is an admin action now: photos arrive uncategorised and are shown
    // in capture-date order. The caption is stored verbatim for reference only.
    const memberId = await upsertMember(trip.id, message)

    // Videos contribute a poster frame; the original stays in Telegram.
    let visual = buf
    // Telegram reports the length, so there is no reason to shell out to
    // ffprobe and throw the answer away as this used to.
    const durationSec: number | null = message.video?.duration ?? null
    if (kind === 'video') {
      const poster = await posterFromBuffer(buf)
      if (!poster) return await finish(row.id, 'SKIPPED', 'ffmpeg unavailable for video poster')
      visual = poster
    }

    // Thumb only. The 2000px copy is generated at publish time (see
    // `publishAlbum`), which is what keeps a 5,000-photo trip inside the free
    // storage tier: the grid never needs more than a thumb, and most photos are
    // never opened.
    const variants = await makeThumb(visual)
    const id = crypto.randomUUID()
    const thumbKey = `thumb/${trip.id}/${id}.jpg`
    const posterKey = kind === 'video' ? `poster/${trip.id}/${id}.jpg` : ''
    // Empty until published; the photo route falls back to the thumb.
    const webKey = ''

    // Derivatives first: a photo row must never point at a missing object.
    if (deps.storeObjects !== false) {
      await putObject(thumbKey, variants.thumb)
      if (posterKey) await putObject(posterKey, variants.thumb)
    }

    const capture = await readCaptureTime(
      kind === 'video' ? visual : buf,
      message.date,
      trip.time_zone,
    )

    const inserted = await queryOne<{ id: string }>(
      `insert into photo
         (id, trip_id, chat_id, message_id, media_group_id, file_unique_id, file_id,
          member_id, caption, taken_at, taken_at_source, sort_index, width, height,
          bytes, web_key, thumb_key, blur_color, duration_sec, poster_key)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
       on conflict (file_unique_id) do nothing
       returning id`,
      [
        id,
        trip.id,
        row.chat_id,
        String(message.message_id),
        message.media_group_id ?? null,
        file.file_unique_id,
        file.file_id,
        memberId,
        message.caption ?? '',
        capture.at,
        capture.source,
        0,
        variants.width,
        variants.height,
        String(file.file_size ?? buf.length),
        webKey,
        thumbKey,
        variants.dominant,
        durationSec,
        posterKey,
      ],
    )

    await query('update telegram_update set status = $2, last_error = $3 where id = $1', [
      row.id, 'DONE', inserted ? '' : 'duplicate',
    ])

    return { status: 'done', photoId: inserted?.id }
  } catch (err) {
    return retryLater(row.id, row.attempts, err)
  }
}

async function retryLater(id: string, attemptsSoFar: number, err: unknown): Promise<ProcessResult> {
  const message = err instanceof Error ? err.message : String(err)
  const attempts = attemptsSoFar + 1
  const backoffMs = Math.min(30 * 60_000, 5_000 * 3 ** (attempts - 1))
  await query(
    `update telegram_update
        set status = $2, attempts = $3, last_error = $4, next_run_at = $5
      where id = $1`,
    [id, attempts >= 6 ? 'FAILED' : 'PENDING', attempts, message.slice(0, 500), new Date(Date.now() + backoffMs)],
  )
  console.error(`[ingest] update ${id} failed (attempt ${attempts}):`, message)
  return { status: 'retry', reason: message }
}

async function finish(id: string, status: 'DONE' | 'SKIPPED', reason: string, photoId?: string): Promise<ProcessResult> {
  await query('update telegram_update set status = $2, last_error = $3 where id = $1', [id, status, reason])
  return { status: status === 'DONE' ? 'done' : 'skipped', reason, photoId }
}

async function upsertMember(tripId: string, message: TgMessage): Promise<string | null> {
  const from = message.from
  if (!from) return null
  const row = await queryOne<{ id: string }>(
    `insert into member (trip_id, tg_user_id, username, display_name)
     values ($1, $2, $3, $4)
     on conflict (trip_id, tg_user_id) do update set username = excluded.username
     returning id`,
    [tripId, String(from.id), from.username ?? '', displayName(from)],
  )
  return row?.id ?? null
}

async function posterFromBuffer(buf: Buffer): Promise<Buffer | null> {
  const fs = await import('node:fs/promises')
  const os = await import('node:os')
  const path = await import('node:path')
  const tmp = path.join(os.tmpdir(), `trip-video-${crypto.randomUUID()}.mp4`)
  try {
    await fs.writeFile(tmp, buf)
    const poster = await videoPoster(tmp)
    return poster
  } finally {
    await fs.unlink(tmp).catch(() => {})
  }
}

/**
 * Drain the queue. Called by the webhook tail and by the worker's periodic tick.
 * Rows are claimed with FOR UPDATE SKIP LOCKED so two workers never fight over
 * the same update.
 */
export async function drainQueue(limit = 10): Promise<{ processed: number; touched: Set<string> }> {
  const touched = new Set<string>()
  const claimed = await claim(limit)
  let processed = 0

  for (const row of claimed) {
    const result = await processUpdate(row.id)
    if (result.status !== 'retry') processed += 1
    touched.add(row.chat_id)
  }

  // One revalidation per drain, not per photo: 40 photos = one rebuild.
  if (processed > 0 && touched.size > 0) {
    const trips = await query<{ slug: string }>(
      `select slug from trip where chat_id = any($1::bigint[])`,
      [[...touched]],
    )
    await Promise.all(trips.map((t) => revalidateTrip(t.slug)))
  }

  return { processed, touched }
}

async function claim(limit: number): Promise<Array<{ id: string; chat_id: string }>> {
  return transaction(async (client: DbClient) => {
    const { rows } = await client.query<{ id: string; chat_id: string }>(
      `select id, chat_id
         from telegram_update
        where status = 'PENDING'
          and next_run_at <= now()
          -- leave a media group alone until it has stopped arriving, so its
          -- photos are ordered as one batch
          and (media_group_id is null or created_at < now() - interval '1500 milliseconds')
        order by created_at asc
        limit $1
        for update skip locked`,
      [limit],
    )
    if (rows.length) {
      await client.query(
        `update telegram_update set status = 'RUNNING' where id = any($1::uuid[])`,
        [rows.map((r) => r.id)],
      )
    }
    return rows
  })
}
