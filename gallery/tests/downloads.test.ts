/**
 * Download tokens: the seam between "the web app decided you may" and "the
 * ingest host has the bytes".
 *
 * The failure that matters is not a forged token (HMAC handles that) — it is the
 * two hosts disagreeing. So the tests check the exact contract both sides share.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import {
  DOWNLOAD_TOKEN_TTL_MS,
  mintDownloadUrl,
  originalsHost,
  verifyDownloadToken,
} from '@/lib/downloads'

const PHOTO = '11111111-2222-3333-4444-555555555555'

function params(url: string) {
  const parsed = new URL(url)
  return {
    exp: parsed.searchParams.get('exp'),
    sig: parsed.searchParams.get('sig'),
  }
}

beforeEach(() => {
  process.env.ORIGINAL_DOWNLOAD_SECRET = 'test-secret'
  process.env.ORIGINALS_HOST = 'https://ingest.example.com'
})

describe('download tokens', () => {
  it('mints a URL on the ingest host that verifies', () => {
    const url = mintDownloadUrl(PHOTO)
    expect(url.startsWith('https://ingest.example.com/dl/')).toBe(true)
    expect(url).toContain(`/dl/${PHOTO}?`)
    const { exp, sig } = params(url)
    expect(verifyDownloadToken(PHOTO, exp, sig)).toBe(true)
  })

  it('expires', () => {
    const url = mintDownloadUrl(PHOTO)
    const { exp, sig } = params(url)
    const justBefore = Number(exp) * 1000 - 1
    const justAfter = Number(exp) * 1000 + 1
    expect(verifyDownloadToken(PHOTO, exp, sig, justBefore)).toBe(true)
    expect(verifyDownloadToken(PHOTO, exp, sig, justAfter)).toBe(false)
  })

  it('is bound to one photo', () => {
    const { exp, sig } = params(mintDownloadUrl(PHOTO))
    const other = '99999999-2222-3333-4444-555555555555'
    expect(verifyDownloadToken(other, exp, sig)).toBe(false)
  })

  it('rejects a tampered expiry — the obvious attack on a signed URL', () => {
    const { exp, sig } = params(mintDownloadUrl(PHOTO))
    const extended = String(Number(exp) + 86_400)
    expect(verifyDownloadToken(PHOTO, extended, sig)).toBe(false)
  })

  it('rejects a token signed with a different secret', () => {
    const { exp, sig } = params(mintDownloadUrl(PHOTO))
    process.env.ORIGINAL_DOWNLOAD_SECRET = 'rotated-secret'
    expect(verifyDownloadToken(PHOTO, exp, sig)).toBe(false)
  })

  it('rejects missing or malformed parameters instead of throwing', () => {
    expect(verifyDownloadToken(PHOTO, null, null)).toBe(false)
    expect(verifyDownloadToken(PHOTO, 'not-a-number', 'sig')).toBe(false)
    expect(verifyDownloadToken(PHOTO, '1', '')).toBe(false)
    expect(verifyDownloadToken(PHOTO, '9999999999', 'short')).toBe(false)
  })

  it('the TTL is short — a leaked URL is worth minutes, not weeks', () => {
    expect(DOWNLOAD_TOKEN_TTL_MS).toBeLessThanOrEqual(15 * 60_000)
    const { exp } = params(mintDownloadUrl(PHOTO))
    const ttl = Number(exp) * 1000 - Date.now()
    expect(ttl).toBeGreaterThan(0)
    expect(ttl).toBeLessThanOrEqual(DOWNLOAD_TOKEN_TTL_MS)
  })

  it('fails closed when the hosts are not configured', () => {
    delete process.env.ORIGINAL_DOWNLOAD_SECRET
    expect(() => mintDownloadUrl(PHOTO)).toThrow(/ORIGINAL_DOWNLOAD_SECRET/)
    process.env.ORIGINAL_DOWNLOAD_SECRET = 'test-secret'
    delete process.env.ORIGINALS_HOST
    expect(originalsHost()).toBe('')
    expect(() => mintDownloadUrl(PHOTO)).toThrow(/ORIGINALS_HOST/)
  })
})
