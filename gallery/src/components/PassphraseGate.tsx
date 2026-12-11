'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'

/**
 * Passphrase gate for a share link.
 *
 * The passphrase is posted, verified server-side against a scrypt hash, and
 * exchanged for an httpOnly cookie scoped to this album. It never appears in a
 * URL, so it does not end up in a screenshot of the address bar, a shared link,
 * or a server access log.
 */
export default function PassphraseGate({ shareSlug }: { shareSlug: string }) {
  const router = useRouter()
  const [passphrase, setPassphrase] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      const res = await fetch(`/api/s/${shareSlug}/unlock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passphrase }),
      })
      const data = (await res.json().catch(() => ({}))) as { error?: string }
      if (!res.ok) {
        setError(data.error || 'Could not unlock this album.')
        return
      }
      router.refresh()
    } catch {
      setError('Network error — please try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="wrap gate-wrap">
      <form onSubmit={submit} className="gate">
        <span className="eyebrow">Private album</span>
        <h1 className="serif gate-title">This album needs a passphrase</h1>
        <p className="gate-sub">Ask the organiser for it — they set it when they shared this link.</p>
        <label className="gate-label">
          <span>Passphrase</span>
          <input
            type="password"
            value={passphrase}
            onChange={(e) => setPassphrase(e.target.value)}
            autoComplete="off"
            autoFocus
            required
            className="gate-input"
          />
        </label>
        {error ? (
          <p className="gate-error" role="alert">
            {error}
          </p>
        ) : null}
        <button type="submit" className="gate-btn" disabled={busy}>
          {busy ? 'Checking…' : 'Open album'}
        </button>
      </form>
    </main>
  )
}
