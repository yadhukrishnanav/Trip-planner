/**
 * Telegram Bot API client — pointed at a LOCAL bot api server by default.
 *
 * With --local, getFile returns an absolute path on the bot-api container's
 * disk and the file can be read straight off a shared volume: no public
 * download, no 20 MB cap, originals stay full quality (spec §2.2).
 */
import fs from 'node:fs/promises'

export interface TgFile {
  file_id: string
  file_unique_id: string
  file_size?: number
  file_path?: string
  width?: number
  height?: number
  duration?: number
}

export interface TgPhotoSize extends TgFile {
  width: number
  height: number
}

export interface TgMessage {
  message_id: number
  date: number
  media_group_id?: string
  caption?: string
  chat: { id: number; type: string; title?: string }
  from?: { id: number; is_bot: boolean; username?: string; first_name?: string; last_name?: string }
  photo?: TgPhotoSize[]
  document?: TgFile & { mime_type?: string; file_name?: string }
  video?: TgFile & { mime_type?: string; duration?: number; width?: number; height?: number }
  reply_to_message?: { message_id: number; caption?: string }
}

export interface TgUpdate {
  update_id: number
  message?: TgMessage
  edited_message?: TgMessage
  channel_post?: TgMessage
  edited_channel_post?: TgMessage
}

const BASE = (process.env.BOT_API_BASE ?? 'https://api.telegram.org').replace(/\/+$/, '')
const TOKEN = process.env.TELEGRAM_BOT_TOKEN ?? ''

function url(method: string): string {
  return `${BASE}/bot${TOKEN}/${method}`
}

export interface TgResponse<T> {
  ok: boolean
  result?: T
  description?: string
  parameters?: { retry_after?: number }
}

export async function tgCall<T>(method: string, body?: unknown): Promise<TgResponse<T>> {
  const res = await fetch(url(method), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  })
  const text = await res.text()
  try {
    return JSON.parse(text) as TgResponse<T>
  } catch {
    return { ok: false, description: `non-JSON response (HTTP ${res.status})` }
  }
}

/**
 * Read a file's bytes. Prefers the local bot-api disk path (free, uncapped),
 * falls back to the public file endpoint.
 */
export async function downloadFile(file: TgFile): Promise<Buffer> {
  const info = await tgCall<TgFile>('getFile', { file_id: file.file_id })
  if (!info.ok || !info.result?.file_path) {
    throw new Error(`getFile failed: ${info.description ?? 'no file_path'}`)
  }
  const filePath = info.result.file_path
  // --local gives an absolute path on the bot-api host, shared via a volume
  if (filePath.startsWith('/')) {
    return fs.readFile(filePath)
  }
  const res = await fetch(`${BASE}/file/bot${TOKEN}/${filePath}`)
  if (!res.ok) throw new Error(`file download failed (${res.status})`)
  return Buffer.from(await res.arrayBuffer())
}

/**
 * Remove a message from a chat.
 *
 * This is the only way a photo actually leaves the archive. The Bot API emits no
 * `message_deleted` update for groups or channels, so nothing else tells us a
 * member removed a post; and the reverse — us removing one — is a call the bot
 * has to make. Needs the bot to be an admin of that chat.
 *
 * Returns a reason rather than throwing: a failed delete is a real problem for
 * the organiser, but it must not roll back a tombstone that already succeeded.
 */
export async function deleteMessage(
  chatId: string | number | bigint,
  messageId: string | number,
): Promise<{ ok: boolean; reason?: string }> {
  try {
    const res = await tgCall<boolean>('deleteMessage', {
      // Telegram wants a JSON number; bigint does not serialise, and PGlite can
      // hand back either a string or a number for the same column.
      chat_id: typeof chatId === 'string' || typeof chatId === 'bigint' ? Number(chatId) : chatId,
      message_id: Number(messageId),
    })
    return res.ok ? { ok: true } : { ok: false, reason: res.description ?? 'deleteMessage refused' }
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) }
  }
}

/** The largest photo size in a message. Telegram sends several. */
export function largestPhoto(msg: TgMessage): TgPhotoSize | null {
  if (!msg.photo?.length) return null
  return msg.photo.reduce((best, p) => (p.width * p.height > best.width * best.height ? p : best))
}

export type IngestKind = 'photo' | 'video' | 'document-image' | 'unsupported'

export function classify(msg: TgMessage): { kind: IngestKind; file: TgFile | null } {
  const photo = largestPhoto(msg)
  if (photo) return { kind: 'photo', file: photo }
  if (msg.video) return { kind: 'video', file: msg.video }
  if (msg.document?.mime_type?.startsWith('image/')) return { kind: 'document-image', file: msg.document }
  return { kind: 'unsupported', file: null }
}

/** Human display name from a Telegram user. */
export function displayName(user: TgMessage['from']): string {
  if (!user) return 'Someone'
  const full = [user.first_name, user.last_name].filter(Boolean).join(' ').trim()
  return full || (user.username ? `@${user.username}` : 'Someone')
}
