/**
 * Create (or reset) the organiser account.
 *
 *   npm run admin:create -- you@example.com 'a long passphrase'
 *
 * The passphrase is never echoed back and the row stores only a scrypt hash with
 * its own salt, so resetting is the same operation as creating: upsert.
 *
 * It refuses a short passphrase rather than warning about one. This account can
 * delete every photo in every trip, and it is the only account.
 */
import { query } from '../src/lib/db'
import { hashPassphrase } from '../src/lib/auth'

const MIN_LENGTH = 12

async function main() {
  const [email, passphrase] = process.argv.slice(2)

  if (!email || !passphrase) {
    console.error("usage: npm run admin:create -- <email> '<passphrase>'")
    process.exit(1)
  }
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    console.error(`that does not look like an email: ${email}`)
    process.exit(1)
  }
  if (passphrase.length < MIN_LENGTH) {
    console.error(`passphrase must be at least ${MIN_LENGTH} characters (got ${passphrase.length}).`)
    console.error('It protects every photo in every trip; a short one is the whole security model gone.')
    process.exit(1)
  }

  const created = await query<{ email: string; created_at: Date }>(
    `insert into admin_user (email, pass_hash)
     values ($1, $2)
     on conflict (email) do update set pass_hash = excluded.pass_hash
     returning email, created_at`,
    [email.trim().toLowerCase(), await hashPassphrase(passphrase)],
  )

  console.log(`\n  organiser: ${created[0]?.email}`)
  console.log(`  sign in at /admin\n`)
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error('could not create the admin user:', err instanceof Error ? err.message : err)
    process.exit(1)
  },
)
