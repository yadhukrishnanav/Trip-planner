import { notFound, redirect } from 'next/navigation'
import { currentAdmin } from '@/lib/admin'
import { loadAlbumById } from '@/lib/album'
import { groupByDay } from '@/lib/time'
import AlbumView from '@/components/AlbumView'

/**
 * /a/[id] — one album as the ADMIN sees it, regardless of whether its share link
 * is public. Kept separate from /s/[slug] on purpose: the admin view must keep
 * working when a link is disabled or expired, and it must never be confused with
 * the public surface.
 */
export const dynamic = 'force-dynamic'

export const metadata = {
  title: 'Album — Admin',
  robots: { index: false, follow: false },
}

export default async function AdminAlbumPage({ params }: { params: Promise<{ id: string }> }) {
  if (!(await currentAdmin())) redirect('/admin')

  const { id } = await params
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound()

  const album = await loadAlbumById(id)
  if (!album) notFound()

  const days = groupByDay(album.photos, album.trip.timeZone)

  return (
    <>
      <div className="admin-viewbar">
        <a className="ghost-link" href="/admin/dashboard">
          ← Back to admin
        </a>
        {album.trip.shareSlug ? (
          <a className="ghost-link" href={`/s/${album.trip.shareSlug}`} target="_blank" rel="noreferrer">
            Open share link
          </a>
        ) : null}
      </div>
      <AlbumView album={album} days={days} mode="shared" />
    </>
  )
}
