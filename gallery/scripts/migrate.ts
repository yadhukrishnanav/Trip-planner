/**
 * Applies migrations/*.sql in filename order, once each, inside a transaction.
 * Usage: DATABASE_URL=... npm run db:migrate
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { closeDb, query, transaction } from '../src/lib/db'

const dir = path.join(process.cwd(), 'migrations')

async function main() {
  await query(`
    create table if not exists schema_migration (
      name        text primary key,
      applied_at  timestamptz not null default now()
    )
  `)
  const rows = await query<{ name: string }>('select name from schema_migration')
  const applied = new Set(rows.map((r) => r.name))

  const files = (await fs.readdir(dir)).filter((f) => f.endsWith('.sql')).sort()
  for (const file of files) {
    if (applied.has(file)) {
      console.log(`skip   ${file}`)
      continue
    }
    const sql = await fs.readFile(path.join(dir, file), 'utf8')
    console.log(`apply  ${file}`)
    // Each migration is atomic: either the whole file lands or nothing does.
    await transaction(async (client) => {
      await client.exec(sql)
      await client.query('insert into schema_migration (name) values ($1)', [file])
    })
  }
  console.log('done')
  await closeDb()
}

main().catch((err) => {
  console.error('migration failed:', err)
  process.exit(1)
})
