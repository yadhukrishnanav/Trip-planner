/**
 * Outbound side effects: bot replies and page revalidation.
 *
 * Both are best-effort. An album that fails to revalidate is stale for a few
 * seconds; a failed bot reply must never fail the ingest — the photo is the
 * product, the acknowledgement is courtesy.
 */

const SITE = (process.env.NEXT_PUBLIC_SITE_URL ?? 'http://localhost:3111').replace(/\/+$/, '')

/**
 * Telegram tolerates roughly 20 messages/minute per chat. Batch replies are
 * already coalesced per media group, this just keeps runaway groups polite.
 */
const lastReplyAt = new Map<number, number>()
const MIN_REPLY_GAP_MS = 3_000

export async function reply(chatId: number, text: string): Promise<boolean> {
  const now = Date.now()
  const last = lastReplyAt.get(chatId) ?? 0
  if (now - last < MIN_REPLY_GAP_MS) return false
  lastReplyAt.set(chatId, now)

  try {
    const { tgCall } = await import('./telegram')
    const res = await tgCall('sendMessage', {
      chat_id: chatId,
      text,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
    })
    return res.ok
  } catch (err) {
    // A missing or unreachable bot API is a courtesy failure, never an ingest one.
    console.error('[notify] reply failed:', err instanceof Error ? err.message : err)
    return false
  }
}

export async function revalidateTrip(slug: string): Promise<boolean> {
  const secret = process.env.REVALIDATE_SECRET
  if (!secret) return false
  try {
    const res = await fetch(`${SITE}/api/revalidate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-revalidate-secret': secret },
      body: JSON.stringify({ tag: `trip:${slug}` }),
    })
    return res.ok
  } catch {
    return false
  }
}

/** "Added 6 photos → Beach day · trip.example.com/t/goa-2026/s/beachday" */
export function batchReply(count: number, label: string, slug: string, key: string): string {
  const noun = count === 1 ? 'photo' : 'photos'
  const where = label ? ` <b>${escapeHtml(label)}</b>` : ' the album'
  const link = key ? `${SITE}/t/${slug}/s/${key}` : `${SITE}/t/${slug}`
  return `Added ${count} ${noun} to${where}.\n${link}`
}

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}
