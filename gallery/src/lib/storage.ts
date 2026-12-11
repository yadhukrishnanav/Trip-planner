/**
 * Storage seam. Three functions, two backends.
 *
 *   supabase mode — web/thumb live in a private bucket, streamed back through
 *                   /api/photo/[id] with cache headers the server controls.
 *   local mode    — same keys on disk under LOCAL_STORAGE_DIR, for the demo and
 *                   for tests. No network, no credentials.
 *
 * Originals are deliberately absent: they stay in the Telegram group forever.
 * Only the view tiers are stored here, which is what keeps a 9,000-photo trip
 * inside the free 1 GB (see ../docs/trip-album-spec.md §7).
 */
import fs from 'node:fs/promises'
import path from 'node:path'

const SUPABASE_URL = (process.env.SUPABASE_URL ?? '').replace(/\/+$/, '')
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY ?? ''
const BUCKET = process.env.SUPABASE_BUCKET ?? 'trip-album'
const LOCAL_DIR = process.env.LOCAL_STORAGE_DIR ?? './demo/storage'

export type StorageMode = 'supabase' | 'local'

export function storageMode(): StorageMode {
  return SUPABASE_URL && SUPABASE_KEY ? 'supabase' : 'local'
}

let bucketReady: Promise<void> | null = null

async function ensureBucket(): Promise<void> {
  if (!bucketReady) {
    bucketReady = (async () => {
      const res = await fetch(`${SUPABASE_URL}/storage/v1/bucket`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${SUPABASE_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ name: BUCKET, public: false }),
      })
      // 400 = already exists
      if (!res.ok && res.status !== 400 && res.status !== 409) {
        throw new Error(`bucket create failed (${res.status}): ${await res.text()}`)
      }
    })().catch((err) => {
      bucketReady = null
      throw err
    })
  }
  return bucketReady
}

function localPath(key: string): string {
  // Keys are generated internally (uuid + suffix) but never trust that blindly.
  if (key.includes('..') || key.startsWith('/')) throw new Error(`bad storage key: ${key}`)
  // An absolute LOCAL_STORAGE_DIR is used as-is. `path.join` does not reset on an
  // absolute segment, so joining would silently place an absolute path INSIDE the
  // project — which is how test fixtures ended up written into the repo.
  const base = path.isAbsolute(LOCAL_DIR) ? LOCAL_DIR : path.join(process.cwd(), LOCAL_DIR)
  // turbopackIgnore keeps the bundler from tracing (and shipping) the whole
  // project just because a path is built at runtime. The directory is resolved
  // from local disk at request time, by design.
  return path.join(/* turbopackIgnore: true */ base, key)
}

export async function putObject(key: string, data: Buffer, contentType = 'image/jpeg'): Promise<void> {
  if (storageMode() === 'supabase') {
    await ensureBucket()
    const res = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${key}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${SUPABASE_KEY}`,
        'Content-Type': contentType,
        'x-upsert': 'true',
      },
      body: new Uint8Array(data),
    })
    if (!res.ok) throw new Error(`storage put failed (${res.status}): ${await res.text()}`)
    return
  }
  const target = localPath(key)
  await fs.mkdir(path.dirname(target), { recursive: true })
  await fs.writeFile(target, data)
}

export async function getObject(key: string): Promise<Buffer | null> {
  if (storageMode() === 'supabase') {
    const res = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${key}`, {
      headers: { Authorization: `Bearer ${SUPABASE_KEY}` },
    })
    if (res.status === 404) return null
    if (!res.ok) throw new Error(`storage get failed (${res.status})`)
    return Buffer.from(await res.arrayBuffer())
  }
  try {
    return await fs.readFile(localPath(key))
  } catch {
    return null
  }
}

export async function deleteObject(key: string): Promise<void> {
  if (!key) return
  if (storageMode() === 'supabase') {
    await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${key}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${SUPABASE_KEY}` },
    }).catch(() => {})
    return
  }
  await fs.unlink(localPath(key)).catch(() => {})
}
