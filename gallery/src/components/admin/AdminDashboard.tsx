'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import type { AlbumPhoto } from '@/lib/types'
import AdminPhotoGrid from './AdminPhotoGrid'

interface Trip {
  id: string
  slug: string
  title: string
  time_zone: string
}

interface AdminAlbum {
  id: string
  tripId: string
  title: string
  shareSlug: string
  description: string
  isPublic: boolean
  needsPassphrase: boolean
  expiresAt: string | null
  photoCount: number
}

/**
 * The organiser's screen. One trip at a time, a filter across
 * (all · uncategorised · hidden · each album), and two actions: create an album,
 * and move the selected photos into one.
 */
export default function AdminDashboard({
  trips,
  initialTrip,
  counts,
}: {
  trips: Trip[]
  initialTrip: Trip
  counts: { total: number; uncategorised: number; hidden: number }
}) {
  const router = useRouter()
  const [trip, setTrip] = useState(initialTrip)
  const [albums, setAlbums] = useState<AdminAlbum[]>([])
  const [photos, setPhotos] = useState<AlbumPhoto[]>([])
  const [filter, setFilter] = useState<'all' | 'none' | 'hidden' | string>('none')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [toast, setToast] = useState('')
  const [newTitle, setNewTitle] = useState('')
  const [newPassphrase, setNewPassphrase] = useState('')
  const [newExpiry, setNewExpiry] = useState(0)
  const [showCreate, setShowCreate] = useState(false)

  const flash = useCallback((msg: string) => {
    setToast(msg)
    setTimeout(() => setToast(''), 2600)
  }, [])

  const loadAlbums = useCallback(async () => {
    const res = await fetch('/api/admin/albums')
    if (!res.ok) return
    const data = (await res.json()) as { albums: AdminAlbum[] }
    setAlbums(data.albums.filter((a) => a.tripId === trip.id))
  }, [trip.id])

  const loadPhotos = useCallback(async () => {
    const qs = new URLSearchParams({ tripId: trip.id })
    if (filter === 'none') qs.set('albumId', 'none')
    else if (filter === 'hidden') qs.set('view', 'hidden')
    else if (filter !== 'all') qs.set('albumId', filter)
    const res = await fetch(`/api/admin/photos?${qs}`)
    if (!res.ok) return
    const data = (await res.json()) as { photos: AlbumPhoto[] }
    // The public read model always excludes hidden photos, so the bin has to be
    // requested explicitly — otherwise "hidden" looks empty and nothing is
    // recoverable.
    setPhotos(data.photos)
  }, [trip.id, filter])

  // Both fetches are one-shot load-on-mount effects — the canonical way to pull
  // data the server did not already send. The rule below flags them anyway
  // because it looks through the called functions and sees setState.
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    void loadAlbums()
  }, [loadAlbums])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      await loadPhotos()
      if (!cancelled) setSelected(new Set())
    })()
    return () => {
      cancelled = true
    }
  }, [loadPhotos])
  /* eslint-enable react-hooks/set-state-in-effect */

  async function act(action: string, extra: Record<string, unknown> = {}) {
    if (!selected.size) return flash('Select some photos first.')
    setBusy(true)
    try {
      const res = await fetch('/api/admin/photos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, ids: [...selected], tripId: trip.id, ...extra }),
      })
      const data = (await res.json().catch(() => ({}))) as {
        changed?: number
        archived?: number
        error?: string
        warnings?: Array<{ reason: string }>
      }
      if (!res.ok) return flash(data.error || 'That did not work.')

      // Deleting has three outcomes and the organiser deserves all of them: the
      // row went, the archive post went, storage was freed. A warning means the
      // row went but something else did not — never report that as success.
      if (action === 'delete') {
        const stuck = data.warnings?.length ?? 0
        const parts = [`${data.changed ?? 0} deleted`, `${data.archived ?? 0} removed from the archive`]
        flash(stuck ? `${parts.join(' · ')} · ${stuck} could not leave the archive` : parts.join(' · '))
      } else {
        flash(`${data.changed ?? 0} photo${data.changed === 1 ? '' : 's'} updated.`)
      }
      setSelected(new Set())
      await Promise.all([loadPhotos(), loadAlbums()])
      router.refresh()
    } finally {
      setBusy(false)
    }
  }

  /**
   * Generate the 2000px copies for one album, a batch at a time.
   *
   * The endpoint is bounded by the function's wall clock, so a large album is a
   * loop with a progress message rather than one request that might be killed
   * halfway. `remaining` is what tells us to go again.
   */
  async function publish(albumId: string, title: string) {
    setBusy(true)
    try {
      let done = 0
      for (let round = 0; round < 20; round++) {
        flash(`Preparing ${title}… ${done} done`)
        const res = await fetch(`/api/admin/albums/${albumId}/publish`, { method: 'POST' })
        const data = (await res.json().catch(() => ({}))) as {
          generated?: number
          published?: number
          remaining?: number
          failed?: Array<{ reason: string }>
          error?: string
        }
        if (!res.ok) return flash(data.error || 'Publishing failed.')

        done = data.published ?? done
        if (!data.remaining) {
          const problems = data.failed?.length ?? 0
          return flash(
            problems
              ? `${done} ready · ${problems} could not reach the archive — try again`
              : `${done} photos ready to view full size.`,
          )
        }
      }
      flash('Still working — run it once more to finish.')
    } finally {
      setBusy(false)
    }
  }

  async function createAlbum() {
    if (!newTitle.trim()) return flash('Give the album a name.')
    setBusy(true)
    try {
      const res = await fetch('/api/admin/albums', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tripId: trip.id,
          title: newTitle.trim(),
          passphrase: newPassphrase.trim() || undefined,
          expiresInDays: newExpiry || undefined,
        }),
      })
      const data = (await res.json().catch(() => ({}))) as { album?: { id: string }; error?: string }
      if (!res.ok || !data.album) return flash(data.error || 'Could not create the album.')
      setNewTitle('')
      setNewPassphrase('')
      setNewExpiry(0)
      setShowCreate(false)
      await loadAlbums()
      flash('Album created — now move photos into it.')
      setFilter(data.album.id)
    } finally {
      setBusy(false)
    }
  }

  async function updateAlbum(id: string, body: Record<string, unknown>, message: string) {
    const res = await fetch(`/api/admin/albums/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (!res.ok) return flash('Could not update the album.')
    await loadAlbums()
    flash(message)
  }

  async function logout() {
    await fetch('/api/admin/logout', { method: 'POST' })
    router.replace('/admin')
    router.refresh()
  }

  const filters = useMemo(
    () => [
      { key: 'none', label: 'Uncategorised', n: counts.uncategorised },
      { key: 'all', label: 'All photos', n: counts.total },
      ...albums.map((a) => ({ key: a.id, label: a.title, n: a.photoCount })),
      { key: 'hidden', label: 'Hidden', n: counts.hidden },
    ],
    [albums, counts],
  )

  return (
    <div className="admin">
      <header className="admin-head">
        <div>
          <span className="eyebrow">Admin</span>
          <h1 className="serif admin-title">{trip.title}</h1>
        </div>
        <div className="admin-head-actions">
          <a className="ghost-link" href={`/t/${trip.slug}`} target="_blank" rel="noreferrer">
            View trip
          </a>
          <button className="ghost-link" onClick={logout}>
            Sign out
          </button>
        </div>
      </header>

      {trips.length > 1 ? (
        <select
          className="admin-select"
          value={trip.id}
          onChange={(e) => {
            const next = trips.find((t) => t.id === e.target.value)
            if (next) {
              setTrip(next)
              setFilter('none')
            }
          }}
        >
          {trips.map((t) => (
            <option key={t.id} value={t.id}>
              {t.title}
            </option>
          ))}
        </select>
      ) : null}

      <nav className="admin-filters" aria-label="Filter photos">
        {filters.map((f) => (
          <button
            key={f.key}
            className="chip"
            aria-current={filter === f.key}
            onClick={() => setFilter(f.key)}
          >
            {f.label}
            <span className="n">{f.n}</span>
          </button>
        ))}
      </nav>

      <div className="admin-toolbar">
        <span className="admin-count">
          {selected.size ? `${selected.size} selected` : `${photos.length} shown`}
        </span>
        <div className="admin-actions">
          {albums.length > 0 ? (
            <select
              className="admin-select"
              defaultValue=""
              disabled={busy || !selected.size}
              onChange={(e) => {
                if (e.target.value) void act('assign', { albumId: e.target.value })
                e.currentTarget.value = ''
              }}
            >
              <option value="">Move to album…</option>
              {albums.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.title}
                </option>
              ))}
            </select>
          ) : null}
          <button className="btn" disabled={busy || !selected.size} onClick={() => act('unassign')}>
            Remove from album
          </button>
          <button className="btn" disabled={busy || !selected.size} onClick={() => act('hide')}>
            Hide
          </button>
          <button className="btn" disabled={busy || !selected.size} onClick={() => act('unhide')}>
            Unhide
          </button>
          <button
            className="btn btn-danger"
            disabled={busy || !selected.size}
            onClick={() => {
              if (window.confirm(`Delete ${selected.size} photo(s) from the site? The Telegram originals stay.`)) {
                void act('delete')
              }
            }}
          >
            Delete
          </button>
          <button className="btn btn-primary" onClick={() => setShowCreate((v) => !v)}>
            New album
          </button>
        </div>
      </div>

      {showCreate ? (
        <div className="admin-card">
          <h2 className="admin-card-title">New album</h2>
          <div className="admin-form">
            <label>
              <span>Name</span>
              <input value={newTitle} onChange={(e) => setNewTitle(e.target.value)} placeholder="Beach days" />
            </label>
            <label>
              <span>Passphrase (optional)</span>
              <input
                value={newPassphrase}
                onChange={(e) => setNewPassphrase(e.target.value)}
                placeholder="leave empty for an open link"
              />
            </label>
            <label>
              <span>Expires</span>
              <select value={newExpiry} onChange={(e) => setNewExpiry(Number(e.target.value))}>
                <option value={0}>Never</option>
                <option value={7}>7 days</option>
                <option value={30}>30 days</option>
                <option value={90}>90 days</option>
              </select>
            </label>
            <button className="btn btn-primary" disabled={busy} onClick={createAlbum}>
              Create
            </button>
          </div>
        </div>
      ) : null}

      {albums.length > 0 ? (
        <section className="admin-albums">
          <h2 className="admin-section-title">Share links</h2>
          {albums.map((a) => (
            <div key={a.id} className="album-row">
              <div className="album-row-main">
                <strong>{a.title}</strong>
                <span className="album-row-meta">
                  {a.photoCount} photos
                  {a.needsPassphrase ? ' · passphrase' : ' · open link'}
                  {a.expiresAt ? ` · expires ${new Date(a.expiresAt).toLocaleDateString()}` : ''}
                  {!a.isPublic ? ' · disabled' : ''}
                </span>
              </div>
              <div className="album-row-actions">
                <code className="share-url">{`/s/${a.shareSlug}`}</code>
                <button
                  className="btn"
                  onClick={() => {
                    void navigator.clipboard
                      .writeText(`${window.location.origin}/s/${a.shareSlug}`)
                      .then(() => flash('Link copied.'), () => flash('Copy failed.'))
                  }}
                >
                  Copy
                </button>
                <button
                  className="btn"
                  onClick={() =>
                    updateAlbum(
                      a.id,
                      { regenerateLink: true },
                      'New link generated — the old one stops working.',
                    )
                  }
                >
                  New link
                </button>
                <button
                  className="btn"
                  onClick={() =>
                    updateAlbum(a.id, { isPublic: !a.isPublic }, a.isPublic ? 'Link disabled.' : 'Link enabled.')
                  }
                >
                  {a.isPublic ? 'Disable' : 'Enable'}
                </button>
                {/* Thumbs are generated at ingest; the 2000px copies are not.
                    Publishing is the step that pays for them, so it is a
                    deliberate button rather than something that happens behind
                    an upload. */}
                <button className="btn" disabled={busy} onClick={() => void publish(a.id, a.title)}>
                  {a.isPublic ? 'Refresh full size' : 'Publish full size'}
                </button>
              </div>
            </div>
          ))}
        </section>
      ) : null}

      <AdminPhotoGrid
        photos={photos}
        selected={selected}
        onToggle={(id) =>
          setSelected((prev) => {
            const next = new Set(prev)
            if (next.has(id)) next.delete(id)
            else next.add(id)
            return next
          })
        }
        onSelectAll={() =>
          setSelected((prev) => (prev.size === photos.length ? new Set() : new Set(photos.map((p) => p.id))))
        }
      />

      {toast ? <div className="toast">{toast}</div> : null}
    </div>
  )
}
