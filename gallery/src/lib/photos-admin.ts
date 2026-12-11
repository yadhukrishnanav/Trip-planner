/**
 * Organiser mutations on photos, in one place.
 *
 * The route handlers stay thin (auth, validation, HTTP) and this module owns the
 * three-step shape that a delete actually needs. Getting that order wrong is
 * how photo albums leak:
 *
 *   1. tombstone   — the row becomes permanently dead. Ingest refuses to
 *                    resurrect it, so a replayed webhook or a re-post of the
 *                    same file cannot bring it back.
 *   2. delete the message — the bytes leave the archive. Nothing else does
 *                    this, because Telegram never tells us about deletions.
 *   3. delete the derivatives — storage stops being billed for a photo that no
 *                    longer exists.
 *
 * Steps 2 and 3 are best-effort and reported individually: a chat the bot is no
 * longer an admin of, or an object that was already gone, must not undo a
 * tombstone that has already landed.
 */
import { query, queryOne } from '@/lib/db'
import { deleteObject } from '@/lib/storage'
import { deleteMessage } from '@/lib/telegram'

export interface DeleteOutcome {
  tombstoned: number
  objectsRemoved: number
  messagesRemoved: number
  /** per-photo problems the organiser should see, never fatal */
  warnings: Array<{ photoId: string; step: 'archive' | 'storage'; reason: string }>
}

interface DeletableRow {
  id: string
  /**
   * `bigint` arrives as a string from `pg` and as a number from PGlite. Both are
   * legitimate; the type says so rather than forcing a cast at the call site.
   */
  chat_id: string | number | null
  message_id: string
  web_key: string
  thumb_key: string
  poster_key: string
}

export interface DeleteDeps {
  removeMessage?: (chatId: string | number, messageId: string) => Promise<{ ok: boolean; reason?: string }>
  removeObject?: (key: string) => Promise<void>
}

/**
 * Permanently delete photos that already passed the ownership check upstream.
 *
 * Returns counts so the admin UI can be honest: "3 deleted, 1 still in the
 * archive" is actionable; a flat "done" hides a bot that lost its permissions.
 */
export async function deletePhotos(ids: string[], deps: DeleteDeps = {}): Promise<DeleteOutcome> {
  const outcome: DeleteOutcome = { tombstoned: 0, objectsRemoved: 0, messagesRemoved: 0, warnings: [] }
  if (!ids.length) return outcome

  const rows = await query<DeletableRow>(
    `select id, chat_id, message_id, web_key, thumb_key, poster_key
       from photo
      where id = any($1::uuid[]) and tombstoned_at is null`,
    [ids],
  )
  if (!rows.length) return outcome

  // Step 1: tombstone first. Until this lands, steps 2 and 3 would leave a live
  // row pointing at objects that no longer exist.
  const tombstoned = await query<{ id: string }>(
    `update photo
        set tombstoned_at = now(), hidden = true, deleted_at = coalesce(deleted_at, now())
      where id = any($1::uuid[]) and tombstoned_at is null
      returning id`,
    [rows.map((r) => r.id)],
  )
  outcome.tombstoned = tombstoned.length
  if (!tombstoned.length) return outcome

  const removeMessage = deps.removeMessage ?? ((c, m) => deleteMessage(c, m))
  const removeObject = deps.removeObject ?? deleteObject

  for (const row of rows) {
    // Step 2: the archive. chat_id is required by 003; older rows without one
    // report it rather than silently leaving the post behind.
    if (!row.chat_id) {
      outcome.warnings.push({ photoId: row.id, step: 'archive', reason: 'no chat recorded for this photo' })
    } else {
      const res = await removeMessage(row.chat_id, String(row.message_id))
      if (res.ok) outcome.messagesRemoved += 1
      else outcome.warnings.push({ photoId: row.id, step: 'archive', reason: res.reason ?? 'refused' })
    }

    // Step 3: the derivatives.
    for (const key of [row.web_key, row.thumb_key, row.poster_key]) {
      if (!key) continue
      try {
        await removeObject(key)
        outcome.objectsRemoved += 1
      } catch (err) {
        outcome.warnings.push({
          photoId: row.id,
          step: 'storage',
          reason: err instanceof Error ? err.message : String(err),
        })
      }
    }
  }

  return outcome
}

/**
 * Restore a hidden photo. Deliberately does NOT un-tombstone: a delete is
 * permanent, and "undo delete" would mean the archive no longer holds the bytes.
 */
export async function restorePhotos(ids: string[]): Promise<number> {
  const rows = await query<{ id: string }>(
    `update photo
        set hidden = false, deleted_at = null
      where id = any($1::uuid[]) and tombstoned_at is null
      returning id`,
    [ids],
  )
  return rows.length
}

/**
 * Fill in web copies for an album and report what is still missing. Used by the
 * publish endpoint; kept here so the admin route does not need to know about
 * Telegram or sharp.
 */
export async function albumPublishState(albumId: string): Promise<{ total: number; published: number }> {
  const row = await queryOne<{ total: string; published: string }>(
    `select count(*) as total,
            count(*) filter (where web_key <> '') as published
       from photo
      where album_id = $1
        and hidden = false
        and deleted_at is null
        and tombstoned_at is null`,
    [albumId],
  )
  return { total: Number(row?.total ?? 0), published: Number(row?.published ?? 0) }
}
