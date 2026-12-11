import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { loadTrip } from '@/lib/album'
import { groupByDay } from '@/lib/time'
import AlbumView from '@/components/AlbumView'

export const revalidate = 60

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params
  const album = await loadTrip(slug)
  if (!album) return { title: 'Album not found' }
  const cover = album.photos[0]?.id
  return {
    title: `${album.trip.title} — Trip Album`,
    description: album.trip.description || `${album.totals.photos} photos from the group.`,
    robots: album.trip.isIndexable ? undefined : { index: false, follow: false },
    openGraph: {
      title: album.trip.title,
      description: `${album.totals.photos} photos · ${album.totals.members} members`,
      images: cover ? [`/api/photo/${cover}?size=web`] : undefined,
    },
  }
}

export default async function TripPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params
  const trip = await loadTrip(slug)
  if (!trip) notFound()

  // Grouping is by capture date only — one chronological stream, no chips by
  // caption. Admin albums are offered as a secondary filter row.
  const days = groupByDay(trip.photos, trip.trip.timeZone)

  return <AlbumView album={trip} days={days} mode="trip" />
}
