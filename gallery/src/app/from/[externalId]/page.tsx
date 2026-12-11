import { notFound, redirect } from 'next/navigation'
import { tripSlugForExternal } from '@/lib/album'

/**
 * /from/[externalId] — the seam with the planner app.
 *
 * Trip-planner links here with the id it already has, and gets redirected to the
 * album for that trip. Two properties matter:
 *
 *  · the planner never needs to know a slug, so re-rolling an album's share link
 *    or renaming a trip slug does not touch the planner's data;
 *  · an unknown or unpublished trip is a 404 rather than a redirect loop, so a
 *    planner page with a stale link fails visibly.
 *
 * `?u` is optional and purely cosmetic: the planner passes its own site URL so a
 * trip with no gallery yet lands back on the planner rather than on a 404. The
 * value is never fetched or trusted beyond being a plausible http(s) URL — an
 * open redirect is a phishing primitive, so anything else is ignored.
 *
 * Never cached: the mapping changes when an album is published or unpublished,
 * and a CDN holding the old answer would send people to a dead album.
 */
export const dynamic = 'force-dynamic'

/** Only absolute http(s) URLs are echoed back; anything else is dropped. */
function safeBack(url: string | null): string | null {
  if (!url) return null
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null
    return parsed.toString()
  } catch {
    return null
  }
}

export default async function FromPlanner({
  params,
  searchParams,
}: {
  params: Promise<{ externalId: string }>
  searchParams: Promise<{ u?: string }>
}) {
  const { externalId } = await params
  const { u } = await searchParams

  const slug = await tripSlugForExternal(decodeURIComponent(externalId))
  if (!slug) {
    const back = safeBack(u ?? null)
    if (back) redirect(back)
    notFound()
  }
  redirect(`/t/${slug}`)
}
