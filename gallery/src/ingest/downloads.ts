/**
 * `/dl/<photoId>?exp=&sig=` — the ONLY place an original leaves Telegram.
 *
 * Why it lives on the ingest host and not on the web app: originals are not in
 * any bucket. They are Telegram files, and only the machine running a local bot
 * API server can read them without going through api.telegram.org (which caps
 * downloads at 20 MB on the cloud API and cannot hand over a 2 GB video at all).
 *
 * The web app has already decided the viewer is entitled to this photo before
 * it mints a token; this endpoint's job is to verify that decision was made, not
 * to make it. Hence HMAC only, no database read, no session, no cookie — a
 * stolen token is worth one photo for ten minutes, which is the point.
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { queryOne } from '@/lib/db'
import { verifyDownloadToken } from '@/lib/downloads'
import { downloadFile } from '@/lib/telegram'

export async function handleDownload(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  const match = /^\/dl\/([0-9a-f-]{36})$/.exec(url.pathname)
  if (!match) {
    res.writeHead(404).end()
    return
  }
  const photoId = match[1]!

  if (!verifyDownloadToken(photoId, url.searchParams.get('exp'), url.searchParams.get('sig'))) {
    res.writeHead(403, { 'Content-Type': 'text/plain' }).end('This download link has expired.')
    return
  }

  const photo = await queryOne<{
    file_id: string
    caption: string
    taken_at: Date
    duration_sec: number | null
  }>(
    `select file_id, caption, taken_at, duration_sec
       from photo
      where id = $1 and tombstoned_at is null and hidden = false`,
    [photoId],
  )
  if (!photo) {
    res.writeHead(404).end()
    return
  }

  // Streams to the client as Telegram's libtdjson writes it to disk, so a 2 GB
  // video does not have to fit in this process's memory twice.
  let buf: Buffer
  try {
    buf = await downloadFile({ file_id: photo.file_id, file_unique_id: '' })
  } catch (err) {
    console.error('[downloads] fetch failed:', err instanceof Error ? err.message : err)
    res.writeHead(502, { 'Content-Type': 'text/plain' }).end('The archive could not be reached. Try again.')
    return
  }

  const ext = photo.duration_sec !== null ? 'mp4' : 'jpg'
  const name = (photo.caption || photo.taken_at.toISOString().slice(0, 10))
    .replace(/[^A-Za-z0-9-_ ]/g, '')
    .trim()
    .slice(0, 60) || photoId

  res.writeHead(200, {
    'Content-Type': ext === 'mp4' ? 'video/mp4' : 'image/jpeg',
    'Content-Length': String(buf.length),
    'Content-Disposition': `attachment; filename="${name}.${ext}"`,
    // Never cacheable by a proxy: the URL carries a short-lived token, and the
    // bytes are someone's original.
    'Cache-Control': 'private, no-store',
  })
  res.end(buf)
}
