'use client'

import { useState } from 'react'

/**
 * Native share sheet where available, clipboard otherwise. Uses the Web Share
 * API because the recipient is almost always in a messaging app already.
 */
export default function ShareButton({ title }: { title: string }) {
  const [done, setDone] = useState(false)

  async function share() {
    const url = window.location.href
    if (navigator.share) {
      try {
        await navigator.share({ title, url })
        return
      } catch {
        // user cancelled — fall through to the clipboard
      }
    }
    try {
      await navigator.clipboard.writeText(url)
      setDone(true)
      setTimeout(() => setDone(false), 1800)
    } catch {
      // clipboard blocked; the URL is in the address bar regardless
    }
  }

  return (
    <button className="btn btn-primary" onClick={share}>
      {done ? 'Link copied' : 'Share'}
    </button>
  )
}
