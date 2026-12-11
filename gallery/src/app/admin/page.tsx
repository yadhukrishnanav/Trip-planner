import { redirect } from 'next/navigation'
import { currentAdmin } from '@/lib/admin'
import AdminLogin from '@/components/admin/AdminLogin'

export const dynamic = 'force-dynamic'

export const metadata = {
  title: 'Admin — Trip Album',
  robots: { index: false, follow: false },
}

export default async function AdminLanding() {
  if (await currentAdmin()) redirect('/admin/dashboard')
  return <AdminLogin />
}
