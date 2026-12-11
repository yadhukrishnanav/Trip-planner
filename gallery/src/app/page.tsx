import Link from 'next/link'
import { query } from '@/lib/db'

export const dynamic = 'force-dynamic'

/**
 * Trip index. Intentionally boring: this is the organiser's shelf of albums,
 * the public entry point is the album link itself (/t/[slug]).
 */
export default async function Home() {
  const trips = await query<{
    slug: string
    title: string
    description: string
    photos: string
    members: string
  }>(
    `select t.slug, t.title, t.description,
            (select count(*) from photo p
              where p.trip_id = t.id and p.hidden = false and p.deleted_at is null) as photos,
            (select count(*) from member m where m.trip_id = t.id) as members
       from trip t
      where t.is_published = true
      order by t.created_at desc`,
  )

  return (
    <main className="wrap">
      <header className="trip-head">
        <span className="eyebrow">Trip Album</span>
        <h1 className="trip-title serif">
          Photos from the group chat,
          <br />
          in the order they happened.
        </h1>
        <div className="trip-meta">
          <span>Everyone posts to one Telegram group.</span>
          <span>This page keeps the album.</span>
        </div>
      </header>

      {trips.length === 0 ? (
        <div className="empty">
          <p>No trips yet.</p>
          <p style={{ fontSize: 14 }}>Run <code>npm run demo</code> to load a sample trip.</p>
        </div>
      ) : (
        <div style={{ display: 'grid', gap: 12, marginTop: 32 }}>
          {trips.map((t) => (
            <Link
              key={t.slug}
              href={`/t/${t.slug}`}
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'baseline',
                gap: 16,
                padding: '18px 20px',
                background: 'var(--paper)',
                border: '1px solid var(--line)',
                borderRadius: 'var(--radius)',
              }}
            >
              <span>
                <strong style={{ fontSize: 18 }}>{t.title}</strong>
                {t.description ? (
                  <span style={{ color: 'var(--ink-soft)', fontSize: 14, marginLeft: 10 }}>{t.description}</span>
                ) : null}
              </span>
              <span style={{ color: 'var(--ink-soft)', fontSize: 13, fontVariantNumeric: 'tabular-nums' }}>
                {t.photos} photos · {t.members} members →
              </span>
            </Link>
          ))}
        </div>
      )}

      <footer className="foot">
        Originals stay in your Telegram group — this site only stores the web-sized copies it needs to show them.
      </footer>
    </main>
  )
}
