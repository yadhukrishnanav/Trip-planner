/** Shared read-model types. Dependency-free so pure modules and tests can import them. */

export interface AlbumPhoto {
  id: string
  albumId: string | null
  albumTitle: string | null
  caption: string
  width: number
  height: number
  /** width / height, precomputed server-side so the grid never reflows */
  ratio: number
  blurColor: string
  takenAt: string
  source: 'exif' | 'telegram'
  member: { name: string; username: string } | null
  reactions: number
  isVideo: boolean
  durationSec: number | null
}

export interface AlbumSummary {
  id: string
  title: string
  count: number
  /**
   * The public link, or null when the album is not shared. Only albums that a
   * guest can actually open are offered as navigation — the `/a/<id>` route is
   * the admin view and would bounce a visitor to the login screen.
   */
  shareSlug: string | null
}

export interface AlbumPage {
  trip: {
    id: string
    slug: string
    title: string
    description: string
    startsAt: string | null
    endsAt: string | null
    timeZone: string
    isIndexable: boolean
    /**
     * trip            — the full chronological stream
     * public-link     — an album shared by link, no passphrase
     * passphrase      — an album shared by link, unlocked with a passphrase
     */
    access: 'trip' | 'public-link' | 'passphrase'
    shareSlug: string | null
  }
  /** admin-created albums, for the filter row on the trip page */
  albums: AlbumSummary[]
  photos: AlbumPhoto[]
  nextCursor: string | null
  totals: { photos: number; members: number }
}
