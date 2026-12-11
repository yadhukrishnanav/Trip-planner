/**
 * Publishing an album: the moment 2000px copies are paid for.
 *
 * Ingest stores only thumbs, so before an album is shared its photos have no
 * full-size derivative. This module fills that in — one photo at a time, by
 * pulling the original from Telegram (where it lives for free) and writing a
 * single 2000px object.
 *
 * Why here and not in ingest: a photo that is never published is never opened
 * full-screen, and the storage its web copy would have taken is the difference
 * between fitting in the free tier and not. Cost follows intent.
 *
 * Idempotent: a photo that already has a `web_key` is skipped, so publishing
 * twice costs one DB round trip, and a partial run can simply be repeated.
 */
import { query } from '@/lib/db'
import { makeWeb } from '@/lib/images'
import { getObject, putObject } from '@/lib/storage'
import { downloadFile, type TgFile } from '@/lib/telegram'

export interface PublishResult {
  albumId: string
  total: number
  generated: number
  skipped: number
  failed: Array<{ photoId: string; reason: string }>
}

interface PublishRow {
  id: string
  trip_id: string
  file_id: string
  thumb_key: string
  web_key: string
  is_video: boolean
}

export interface PublishDeps {
  /** injectable for tests: nothing here should require a live bot API server */
  readOriginal?: (file: TgFile) => Promise<Buffer>
  storeObjects?: boolean
}

export async function publishAlbum(albumId: string, deps: PublishDeps = {}): Promise<PublishResult> {
  const result: PublishResult = { albumId, total: 0, generated: 0, skipped: 0, failed: [] }
  if (!albumId) throw new Error('albumId is required')

  const photos = await query<PublishRow>(
    `select id, trip_id, file_id, thumb_key, web_key, (duration_sec is not null) as is_video
       from photo
      where album_id = $1
        and hidden = false
        and deleted_at is null
        and tombstoned_at is null
      order by taken_at asc`,
    [albumId],
  )
  result.total = photos.length

  const read = deps.readOriginal ?? downloadFile

  for (const photo of photos) {
    if (photo.web_key) {
      result.skipped += 1
      continue
    }
    try {
      // A video's full-size view is its poster frame, which already exists at
      // thumb size; deriving "web" from the poster would just upscale it.
      if (photo.is_video) {
        result.skipped += 1
        continue
      }

      const original = await read({ file_id: photo.file_id, file_unique_id: '' })
      const web = await makeWeb(original)
      const key = `web/${photo.trip_id}/${photo.id}.jpg`
      if (deps.storeObjects !== false) await putObject(key, web)
      await query('update photo set web_key = $2 where id = $1', [photo.id, key])
      result.generated += 1
    } catch (err) {
      // One unreachable original must not strand the rest of the album. The
      // lightbox falls back to the thumb, and a re-publish retries the gap.
      result.failed.push({
        photoId: photo.id,
        reason: err instanceof Error ? err.message : String(err),
      })
    }
  }

  return result
}

/**
 * Bytes for one photo at one size, without making the caller know about storage
 * tiers. Used by the photo route so a missing web copy is a graceful fallback
 * rather than a broken image.
 */
export async function readTier(keys: {
  web_key: string
  thumb_key: string
  poster_key: string
}, size: 'thumb' | 'web' | 'poster'): Promise<{ buf: Buffer; actual: 'thumb' | 'web' | 'poster' } | null> {
  const order: Array<'web' | 'thumb' | 'poster'> =
    size === 'web' ? ['web', 'thumb'] : size === 'poster' ? ['poster', 'thumb'] : ['thumb']

  for (const tier of order) {
    const key = tier === 'web' ? keys.web_key : tier === 'poster' ? keys.poster_key : keys.thumb_key
    if (!key) continue
    const buf = await getObject(key)
    if (buf) return { buf, actual: tier }
  }
  return null
}
