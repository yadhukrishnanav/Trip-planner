import { redirect } from 'next/navigation'
import { currentAdmin } from '@/lib/admin'
import { query, queryOne } from '@/lib/db'
import AdminDashboard from '@/components/admin/AdminDashboard'

export const dynamic = 'force-dynamic'

export const metadata = {
  title: 'Albums — Admin',
  robots: { index: false, follow: false },
}

export default async function DashboardPage() {
  if (!(await currentAdmin())) redirect('/admin')

  const trips = await query<{ id: string; slug: string; title: string; time_zone: string }>(
    'select id, slug, title, time_zone from trip order by created_at desc',
  )
  const trip = trips[0]
  if (!trip) {
    return (
      <main className="wrap gate-wrap">
        <div className="gate">
          <span className="eyebrow">Admin</span>
          <h1 className="serif gate-title">No trips yet</h1>
          <p className="gate-sub">
            Connect a Telegram group to a trip first — run <code>npm run demo</code> for sample data.
          </p>
        </div>
      </main>
    )
  }

  const counts = await queryOne<{ total: string; uncategorised: string; hidden: string }>(
    `select count(*) filter (where hidden = false and deleted_at is null) as total,
            count(*) filter (where album_id is null and hidden = false and deleted_at is null) as uncategorised,
            count(*) filter (where hidden = true and deleted_at is null) as hidden
       from photo where trip_id = $1`,
    [trip.id],
  )

  return (
    <AdminDashboard
      trips={trips}
      initialTrip={trip}
      counts={{
        total: Number(counts?.total ?? 0),
        uncategorised: Number(counts?.uncategorised ?? 0),
        hidden: Number(counts?.hidden ?? 0),
      }}
    />
  )
}
