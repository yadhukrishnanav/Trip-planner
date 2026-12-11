import { requireAdmin } from '@/lib/admin'
import { query, queryOne } from '@/lib/db'
import { newShareSlug } from '@/lib/auth'
import { z } from 'zod'

/**
 * /api/admin/albums
 *   GET  — list albums with counts and share state
 *   POST — create an album; body: { tripId, title, description?, passphrase?, expiresInDays? }
 *
 * Every handler calls requireAdmin() first. No admin route trusts a header.
 */
export async function GET() {
  const denied = await requireAdmin()
  if (denied) return denied

  const albums = await query<{
    id: string
    trip_id: string
    title: string
    share_slug: string
    description: string
    is_public: boolean
    has_passphrase: boolean
    expires_at: Date | null
    cover_photo_id: string | null
    n: string
  }>(
    `select a.id, a.trip_id, a.title, a.share_slug, a.description, a.is_public,
            (a.passphrase_hash is not null) as has_passphrase, a.expires_at, a.cover_photo_id,
            count(p.id) as n
       from album a
       left join photo p on p.album_id = a.id and p.hidden = false and p.deleted_at is null
      group by a.id
      order by a.sort_order asc, a.created_at asc`,
  )

  return Response.json({
    albums: albums.map((a) => ({
      id: a.id,
      tripId: a.trip_id,
      title: a.title,
      shareSlug: a.share_slug,
      description: a.description,
      isPublic: a.is_public,
      needsPassphrase: a.has_passphrase,
      expiresAt: a.expires_at?.toISOString() ?? null,
      coverPhotoId: a.cover_photo_id,
      photoCount: Number(a.n),
    })),
  })
}

const createSchema = z.object({
  tripId: z.string().uuid(),
  title: z.string().trim().min(1).max(120),
  description: z.string().trim().max(300).optional().default(''),
  passphrase: z.string().min(4).max(200).optional(),
  expiresInDays: z.number().int().min(0).max(3650).optional(),
})

export async function POST(req: Request) {
  const denied = await requireAdmin()
  if (denied) return denied

  let raw: unknown
  try {
    raw = await req.json()
  } catch {
    return Response.json({ error: 'Invalid request.' }, { status: 400 })
  }

  const parsed = createSchema.safeParse(raw)
  if (!parsed.success) {
    return Response.json({ error: parsed.error.issues[0]?.message ?? 'Invalid request.' }, { status: 400 })
  }
  const { tripId, title, description, passphrase, expiresInDays } = parsed.data

  const trip = await queryOne<{ id: string }>('select id from trip where id = $1', [tripId])
  if (!trip) return Response.json({ error: 'Trip not found.' }, { status: 404 })

  const { hashPassphrase } = await import('@/lib/auth')
  const passphraseHash = passphrase ? await hashPassphrase(passphrase) : null
  const expiresAt =
    expiresInDays && expiresInDays > 0 ? new Date(Date.now() + expiresInDays * 86_400_000) : null

  // Retry the slug on the (very unlikely) collision rather than failing the request.
  for (let attempt = 0; attempt < 4; attempt++) {
    const slug = newShareSlug()
    const created = await queryOne<{ id: string; share_slug: string }>(
      `insert into album (trip_id, title, share_slug, description, passphrase_hash, expires_at)
       values ($1,$2,$3,$4,$5,$6)
       on conflict (share_slug) do nothing
       returning id, share_slug`,
      [tripId, title, slug, description, passphraseHash, expiresAt],
    )
    if (created) {
      return Response.json({ album: { id: created.id, shareSlug: created.share_slug, title } })
    }
  }

  return Response.json({ error: 'Could not create the album.' }, { status: 500 })
}
