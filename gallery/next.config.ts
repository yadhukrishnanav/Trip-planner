import type { NextConfig } from 'next'
import path from 'node:path'

const nextConfig: NextConfig = {
  // Pin the root: this project lives inside another repo in the demo workspace,
  // and without this Turbopack adopts the parent's postcss/tailwind config.
  turbopack: { root: path.resolve(__dirname ?? '.') },
  // The dev server refuses cross-origin requests (403) unless the origin is
  // listed here. The preview proxy serves this app from a *.e2b.app host, so
  // without this any request that carries an Origin header — a cross-origin
  // fetch, an asset preflight, or the platform's own origin probe — is rejected
  // even though the same URL works from localhost.
  allowedDevOrigins: ['*.e2b.app', 'localhost:3100', '127.0.0.1:3100'],
  // PGlite ships wasm and reads local files; pg opens raw sockets. Both must be
  // required at runtime rather than bundled.
  serverExternalPackages: ['@electric-sql/pglite', 'pg'],
  typescript: {
    // Type errors fail the build on purpose. The donor repo set this to true and
    // shipped broken types to production for months.
    ignoreBuildErrors: false,
  },
  reactStrictMode: true,
}

export default nextConfig
