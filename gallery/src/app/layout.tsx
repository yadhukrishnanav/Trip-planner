import type { Metadata } from 'next'
import './globals.css'

const SITE = process.env.NEXT_PUBLIC_SITE_URL ?? 'http://localhost:3111'

export const metadata: Metadata = {
  metadataBase: new URL(SITE),
  title: 'Trip Album',
  description: 'Photos from the group chat, in the order they happened.',
  robots: { index: false, follow: false },
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  )
}
