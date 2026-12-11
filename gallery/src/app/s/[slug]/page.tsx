import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { openShare } from '@/lib/share'
import { groupByDay } from '@/lib/time'
import AlbumView from '@/components/AlbumView'
import PassphraseGate from '@/components/PassphraseGate'

/**
 * /s/[slug] — the share link.
 *
 * This is the only route a recipient needs. It is keyed on an unguessable slug,
 * and `loadSharedAlbum` filters by `album_id` in SQL, so a recipient cannot see,
 * enumerate or paginate to any photo outside this album.
 *
 * Always noindex: a share link is for a set of people, not for search engines.
 */
export const dynamic = 'force-dynamic'

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params
  const result = await openShare(slug)
  const title = result.kind === 'ok' ? result.album.trip.title : 'Shared album'
  const cover = result.kind === 'ok' ? result.album.photos[0]?.id : undefined
  return {
    title,
    robots: { index: false, follow: false, nocache: true },
    openGraph: {
      title,
      images: cover ? [`/api/photo/${cover}?size=web`] : undefined,
    },
  }
}

export default async function SharedPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params
  const result = await openShare(slug)

  if (result.kind === 'missing' || result.kind === 'expired') notFound()

  if (result.kind === 'locked') {
    return <PassphraseGate shareSlug={slug} />
  }

  const album = result.album
  const days = groupByDay(album.photos, album.trip.timeZone).map((d) => ({
    ...d,
    label: d.label,
  }))
  // A day section with no time-of-day noise: this album is a curated set, so the
  // date heading is the point, not the timestamp.
  return <AlbumView album={album} days={days} mode="shared" />
}
