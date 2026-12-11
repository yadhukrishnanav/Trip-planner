import { requireAdmin } from '@/lib/admin'
import { query, queryOne } from '@/lib/db'
import { hashPassphrase } from '@/lib/auth'

/**
 * PATCH /api/admin/albums/:id
 *   { title?, description?, isPublic?, passphrase? (null clears), expiresInDays?, regenerateLink? }
 * DELETE — removes the album. Photos are NOT deleted: they return to the
 *          uncategorised stream, which is what an organiser expects from
 *          "remove the grouping".
 */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const denied = await requireAdmin()
  if (denied) return denied
  const { id } = await params

  let body: Record<string, unknown>
  try {
    body = (await req.json()) as Record<string, unknown>
  } catch {
    return Response.json({ error: 'Invalid request.' }, { status: 400 })
  }

  const sets: string[] = []
  const values: unknown[] = []

  const push = (column: string, value: unknown) => {
    values.push(value)
    sets.push(`${column} = $${values.length}`)
  }

  if (typeof body.title === 'string' && body.title.trim()) push('title', body.title.trim().slice(0, 120))
  if (typeof body.description === 'string') push('description', body.description.trim().slice(0, 300))
  if (typeof body.isPublic === 'boolean') push('is_public', body.isPublic)

  if (body.passphrase === null) push('passphrase_hash', null)
  else if (typeof body.passphrase === 'string' && body.passphrase.length >= 4) {
    push('passphrase_hash', await hashPassphrase(body.passphrase))
  }

  if (typeof body.expiresInDays === 'number') {
    const days = Math.max(0, Math.min(3650, body.expiresInDays))
    push('expires_at', days > 0 ? new Date(Date.now() + days * 86_400_000) : null)
  }

  if (body.regenerateLink === true) {
    const { newShareSlug } = await import('@/lib/auth')
    push('share_slug', newShareSlug())
  }

  if (!sets.length) return Response.json({ error: 'Nothing to update.' }, { status: 400 })

  values.push(id)
  const updated = await queryOne<{ id: string; share_slug: string; is_public: boolean }>(
    `update album set ${sets.join(', ')} where id = $${values.length} returning id, share_slug, is_public`,
    values,
  )
  if (!updated) return Response.json({ error: 'Album not found.' }, { status: 404 })

  return Response.json({ album: { id: updated.id, shareSlug: updated.share_slug, isPublic: updated.is_public } })
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const denied = await requireAdmin()
  if (denied) return denied
  const { id } = await params

  // Detach photos first so the intent is explicit, then drop the album.
  const detached = await query('update photo set album_id = null where album_id = $1 returning id', [id])
  const removed = await queryOne<{ id: string }>('delete from album where id = $1 returning id', [id])
  if (!removed) return Response.json({ error: 'Album not found.' }, { status: 404 })

  return Response.json({ ok: true, photosReturnedToStream: detached.length })
}
