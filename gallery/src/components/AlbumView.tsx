'use client'

import Link from 'next/link'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AlbumPage, AlbumPhoto } from '@/lib/types'
import type { DaySection } from '@/lib/time'
import { groupByDay, shortDay, timeLabel } from '@/lib/time'
import { justify } from '@/lib/justify'
import ShareButton from '@/components/ShareButton'

/**
 * The album page.
 *
 * Three constraints shaped this file:
 *
 * 1. THUMBNAILS LOAD FAST. Tiles get their final size from server-known aspect
 *    ratios, so the grid never reflows. `loading="lazy"` + `decoding="async"`
 *    are left to the browser — no JS intersection observers competing with image
 *    fetch, no blurhash decoding cost. The placeholder is one background colour
 *    the server already computed.
 *
 * 2. MOTION IS FREE. Every animation is CSS: keyframes for the tile reveal, a
 *    transform on hover, view transitions between pages. Zero animation
 *    libraries, zero per-scroll JS. The reveal is `content-visibility`-friendly
 *    and short (220ms) so it never delays painting the image itself.
 *
 * 3. `prefers-reduced-motion` disables all of it, in CSS, for everyone who asks.
 */

const TARGET_ROW_HEIGHT = 260
const GAP = 6

export default function AlbumView({
  album,
  days,
  mode,
}: {
  album: AlbumPage
  days: DaySection[]
  mode: 'trip' | 'shared'
}) {
  const [photos, setPhotos] = useState<AlbumPhoto[]>(() => days.flatMap((d) => d.photos))
  const [nextCursor, setNextCursor] = useState(album.nextCursor)
  const [loading, setLoading] = useState(false)
  const [openIdx, setOpenIdx] = useState<number | null>(null)
  const sentinel = useRef<HTMLDivElement | null>(null)
  const [dayFilter, setDayFilter] = useState<string | null>(null)

  const timeZone = album.trip.timeZone
  const visible = useMemo(
    () => (dayFilter ? photos.filter((p) => dayKeyOf(p, timeZone) === dayFilter) : photos),
    [photos, dayFilter, timeZone],
  )
  const sections = useMemo(() => groupByDay(visible, timeZone), [visible, timeZone])

  const loadMore = useCallback(async () => {
    if (!nextCursor || loading) return
    setLoading(true)
    try {
      const qs = new URLSearchParams({ cursor: nextCursor })
      const endpoint = mode === 'shared' ? `/api/s/${album.trip.shareSlug}` : `/api/t/${album.trip.slug}`
      const res = await fetch(`${endpoint}?${qs}`)
      if (!res.ok) return
      const data = (await res.json()) as { photos: AlbumPhoto[]; nextCursor: string | null }
      setPhotos((prev) => [...prev, ...data.photos])
      setNextCursor(data.nextCursor)
    } finally {
      setLoading(false)
    }
  }, [album.trip.shareSlug, album.trip.slug, mode, nextCursor, loading])

  useEffect(() => {
    const node = sentinel.current
    if (!node) return
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) void loadMore()
      },
      { rootMargin: '900px' },
    )
    io.observe(node)
    return () => io.disconnect()
  }, [loadMore])

  const close = useCallback(() => setOpenIdx(null), [])
  const step = useCallback(
    (dir: 1 | -1) => setOpenIdx((i) => (i === null ? i : (i + dir + visible.length) % visible.length)),
    [visible.length],
  )

  useEffect(() => {
    if (openIdx === null) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close()
      if (e.key === 'ArrowRight') step(1)
      if (e.key === 'ArrowLeft') step(-1)
    }
    window.addEventListener('keydown', onKey)
    document.body.style.overflow = 'hidden'
    return () => {
      window.removeEventListener('keydown', onKey)
      document.body.style.overflow = ''
    }
  }, [openIdx, close, step])

  const active = openIdx !== null ? visible[openIdx] ?? null : null
  const dayKeys = useMemo(() => days.map((d) => ({ key: d.key, count: d.photos.length, iso: d.photos[0]?.takenAt })), [days])

  return (
    <main className="wrap">
      <header className="trip-head">
        <span className="eyebrow">{mode === 'shared' ? 'Shared album' : 'Trip album'}</span>
        <h1 className="trip-title serif">{album.trip.title}</h1>
        <div className="trip-meta">
          <span>{album.totals.photos.toLocaleString()} photos</span>
          {mode === 'trip' ? <span>{album.totals.members} members</span> : null}
          {album.trip.startsAt ? <span>{formatRange(album.trip.startsAt, album.trip.endsAt, timeZone)}</span> : null}
        </div>
        {album.trip.description ? <p className="trip-desc">{album.trip.description}</p> : null}
        <div className="head-actions">
          <ShareButton title={album.trip.title} />
          {/* No "open the full trip" link on a share page: the whole point of a
              scoped link is that its recipients see this album and no more. */}
        </div>
      </header>

      {/* Day filters: the only grouping that happens automatically. */}
      {dayKeys.length > 1 ? (
        <nav className="chips" aria-label="Jump to a day">
          <button className="chip" aria-current={dayFilter === null} onClick={() => setDayFilter(null)}>
            All days<span className="n">{photos.length}</span>
          </button>
          {dayKeys.map((d, i) => (
            <button
              key={d.key}
              className="chip"
              aria-current={dayFilter === d.key}
              onClick={() => setDayFilter(dayFilter === d.key ? null : d.key)}
            >
              <span className="chip-day">{`Day ${i + 1}`}</span>
              {d.iso ? <span className="chip-date">{shortDay(d.iso, timeZone)}</span> : null}
              <span className="n">{d.count}</span>
            </button>
          ))}
        </nav>
      ) : null}

      {/* Only albums that are actually shared get a pill: a guest who taps one
          of these sees that album and nothing else. The unshared remainder is
          the admin's to curate. */}
      {album.albums.some((a) => a.shareSlug) && mode === 'trip' ? (
        <nav className="album-strip" aria-label="Albums">
          {album.albums.map((a) =>
            a.shareSlug ? (
              <Link key={a.id} className="album-pill" href={`/s/${a.shareSlug}`}>
                {a.title}
                <span className="n">{a.count}</span>
              </Link>
            ) : (
              <span key={a.id} className="album-pill is-unshared">
                {a.title}
                <span className="n">{a.count}</span>
              </span>
            ),
          )}
        </nav>
      ) : null}

      {sections.length === 0 ? (
        <div className="empty">
          <p>No photos here yet.</p>
          <p className="empty-sub">Post to the trip&rsquo;s Telegram group and they will appear within a minute.</p>
        </div>
      ) : (
        sections.map((day, dayIndex) => (
          <section key={day.key} className="day-section">
            <div className="day-head">
              <h2 className="serif">{day.label}</h2>
              <span className="count">{day.photos.length}</span>
            </div>
            <JustifiedRows
              photos={day.photos}
              revealIndex={dayIndex}
              onOpen={(photo) => {
                const idx = visible.findIndex((p) => p.id === photo.id)
                if (idx >= 0) setOpenIdx(idx)
              }}
            />
          </section>
        ))
      )}

      <div ref={sentinel} className="sentinel" />
      {loading ? <p className="loading">Loading more…</p> : null}
      {!nextCursor && photos.length > 0 ? <p className="end-of-roll">That&rsquo;s the whole roll.</p> : null}

      <footer className="foot">
        <p>
          Originals live in the trip&rsquo;s Telegram group; this page shows web-sized copies. Ask the organiser to hide
          anything you would rather not have here.
        </p>
      </footer>

      {active ? (
        <Lightbox
          photo={active}
          index={openIdx ?? 0}
          total={visible.length}
          timeZone={timeZone}
          onClose={close}
          onPrev={() => step(-1)}
          onNext={() => step(1)}
        />
      ) : null}
    </main>
  )
}

/* ------------------------------------------------------------------ */

function JustifiedRows({
  photos,
  revealIndex,
  onOpen,
}: {
  photos: AlbumPhoto[]
  revealIndex: number
  onOpen: (p: AlbumPhoto) => void
}) {
  const rows = useMemo(() => justify(photos, { targetHeight: TARGET_ROW_HEIGHT, gap: GAP }), [photos])

  return (
    <div className="rows">
      {rows.map((row, i) => (
        <div className="row" key={i} style={{ height: row.height }}>
          {row.items.map((item, j) => (
            <a
              key={item.photo.id}
              className="tile"
              style={{
                flexBasis: `${item.width}px`,
                aspectRatio: `${item.width} / ${row.height}`,
                background: item.photo.blurColor,
                // Stagger by tile, capped so a long day never crawls in. Tiles
                // below the fold must not use their delay: a delay counts from
                // when the element is rendered and continues while the element
                // sits below the viewport, so a tile deferred by 380ms can still
                // be invisible when it is scrolled to. Inside the first two rows
                // the delay is pure polish on already-painted content, which is
                // why it is bounded to them.
                ...(revealIndex === 0 && i < 2
                  ? { animationDelay: `${Math.min(i * 26 + j * 12, 90)}ms` }
                  : null),
              }}
              onClick={(e) => {
                e.preventDefault()
                onOpen(item.photo)
              }}
              href={`#${item.photo.id}`}
              aria-label={item.photo.caption || 'Open photo'}
            >
              <img
                src={`/api/photo/${item.photo.id}?size=thumb`}
                alt={item.photo.caption || ''}
                width={Math.round(item.width)}
                height={Math.round(row.height)}
                loading="lazy"
                decoding="async"
              />
              {item.photo.isVideo ? <span className="badge">▶ {formatDuration(item.photo.durationSec)}</span> : null}
              {item.photo.member ? <span className="who">{item.photo.member.name}</span> : null}
            </a>
          ))}
        </div>
      ))}
    </div>
  )
}

function Lightbox({
  photo,
  index,
  total,
  timeZone,
  onClose,
  onPrev,
  onNext,
}: {
  photo: AlbumPhoto
  index: number
  total: number
  timeZone: string
  onClose: () => void
  onPrev: () => void
  onNext: () => void
}) {
  return (
    <div className="lb" role="dialog" aria-modal="true" onClick={onClose}>
      <button className="close" onClick={onClose} aria-label="Close">
        ✕
      </button>
      <button className="nav prev" onClick={(e) => { e.stopPropagation(); onPrev() }} aria-label="Previous">
        ‹
      </button>
      <div className="stage" onClick={(e) => e.stopPropagation()}>
        <img src={`/api/photo/${photo.id}?size=web`} alt={photo.caption || ''} />
      </div>
      <button className="nav next" onClick={(e) => { e.stopPropagation(); onNext() }} aria-label="Next">
        ›
      </button>
      <div className="bar" onClick={(e) => e.stopPropagation()}>
        <span>{index + 1} / {total}</span>
        <span>{timeLabel(photo.takenAt, timeZone)}</span>
        {photo.member ? <span>{photo.member.name}</span> : null}
        {photo.albumTitle ? <span className="bar-album">{photo.albumTitle}</span> : null}
        {photo.caption ? <span className="bar-caption">{photo.caption}</span> : null}
        {/* Two downloads, because they are two different things: the 2000px
            copy is already in storage and instant; the original is streamed
            from the Telegram archive and is what you want for printing. */}
        <a href={`/api/photo/${photo.id}?size=web&download=1`} download>
          Download
        </a>
        <a href={`/api/photo/${photo.id}?size=original`} title="Full resolution, streamed from the archive">
          Original
        </a>
      </div>
    </div>
  )
}

/* ---------------------------- formatting ---------------------------- */

function dayKeyOf(photo: AlbumPhoto, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(photo.takenAt))
}

function formatRange(start: string, end: string | null, timeZone: string) {
  const fmt = new Intl.DateTimeFormat('en-GB', { timeZone, day: 'numeric', month: 'short' })
  return end ? `${fmt.format(new Date(start))} – ${fmt.format(new Date(end))}` : fmt.format(new Date(start))
}

function formatDuration(sec: number | null) {
  if (!sec) return ''
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`
}
