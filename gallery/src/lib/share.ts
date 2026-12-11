/**
 * Share-link access checks, in one place so that no page can accidentally skip
 * one. Returns a discriminated result rather than a boolean, because the caller
 * needs to distinguish "not found" from "needs a passphrase" from "expired".
 */
import { cookies } from 'next/headers'
import { findShareAlbum, loadSharedAlbum } from '@/lib/album'
import { hasShareSession, shareCookieName } from '@/lib/auth'
import type { AlbumPage } from '@/lib/types'

/** What the API needs to page an album safely, without trusting the client. */
export interface ShareScope {
  albumId: string
  shareSlug: string
  passphraseProtected: boolean
}

export type ShareResult =
  | { kind: 'ok'; album: AlbumPage; scope: ShareScope }
  | { kind: 'missing' }
  | { kind: 'expired' }
  | { kind: 'locked' }

export async function openShare(shareSlug: string): Promise<ShareResult> {
  const row = await findShareAlbum(shareSlug)
  // Not found, unpublished and revoked all look identical from outside: a share
  // link must not become a way to probe whether an album exists.
  if (!row || !row.is_public) return { kind: 'missing' }
  if (row.expires_at && row.expires_at.getTime() < Date.now()) return { kind: 'expired' }

  if (row.passphrase_hash) {
    const jar = await cookies()
    // Cookie name is scoped to this album only, so unlocking one album never
    // unlocks another.
    const token = jar.get(shareCookieName(shareSlug))?.value
    if (!(await hasShareSession(row.id, token))) return { kind: 'locked' }
  }

  const album = await loadSharedAlbum(shareSlug)
  if (!album) return { kind: 'missing' }
  return {
    kind: 'ok',
    album,
    scope: {
      albumId: row.id,
      shareSlug: row.share_slug,
      passphraseProtected: Boolean(row.passphrase_hash),
    },
  }
}
