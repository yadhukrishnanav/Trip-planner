'use client'

import type { AlbumPhoto } from '@/lib/types'

/**
 * Thumbnail grid for triage. Same visual language as the public album (justified
 * rows from server-known ratios) but clickable-to-select instead of opening.
 *
 * Deliberately not a drag-and-drop board: selecting with taps and one "Move to
 * album" action is fewer moves on a phone, which is where an organiser actually
 * does this.
 */
export default function AdminPhotoGrid({
  photos,
  selected,
  onToggle,
  onSelectAll,
}: {
  photos: AlbumPhoto[]
  selected: Set<string>
  onToggle: (id: string) => void
  onSelectAll: () => void
}) {
  if (!photos.length) {
    return <p className="admin-empty">Nothing here. Try another filter.</p>
  }

  return (
    <section className="admin-grid-wrap">
      <div className="admin-grid-head">
        <button className="btn" onClick={onSelectAll}>
          {selected.size === photos.length ? 'Clear selection' : 'Select all'}
        </button>
      </div>
      <div className="admin-grid">
        {photos.map((photo) => {
          const isSelected = selected.has(photo.id)
          return (
            <button
              key={photo.id}
              type="button"
              className="admin-tile"
              aria-pressed={isSelected}
              onClick={() => onToggle(photo.id)}
              style={{
                aspectRatio: `${photo.ratio}`,
                background: photo.blurColor,
              }}
              title={photo.caption || photo.takenAt}
            >
              <img
                src={`/api/photo/${photo.id}?size=thumb`}
                alt={photo.caption || ''}
                loading="lazy"
                decoding="async"
              />
              {isSelected ? <span className="admin-tick">✓</span> : null}
              {photo.albumTitle ? <span className="admin-tile-album">{photo.albumTitle}</span> : null}
            </button>
          )
        })}
      </div>
    </section>
  )
}
