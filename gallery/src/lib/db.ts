/**
 * Postgres access — one small query surface, two backends.
 *
 *   production  `pg` against Supabase's TRANSACTION pooler (port 6543).
 *   demo        PGlite (Postgres compiled to wasm) on local disk, so the whole
 *               app runs with no credentials and no server to install.
 *
 * The rest of the codebase only ever calls query/queryOne/transaction, so the
 * demo exercises the same SQL that production runs — not a mock.
 *
 * Pooler note: the Supabase SESSION pooler hands each client a dedicated server
 * slot and a tenant has only ~15, which is the classic "not all photos load"
 * incident. Always target 6543 with pgbouncer=true.
 */
import type { PoolClient, QueryResultRow } from 'pg'

export type Row = QueryResultRow

/**
 * The client handed to a transaction callback. Structural, not `pg`'s type, so
 * the same code runs against PGlite in the demo.
 */
export interface DbClient {
  query<T extends Row>(text: string, params?: unknown[]): Promise<{ rows: T[] }>
  /** Multi-statement DDL. The extended protocol used by query() allows one statement. */
  exec(text: string): Promise<void>
}

interface Backend {
  query<T extends Row>(text: string, params: unknown[], client?: unknown): Promise<T[]>
  transaction<T>(fn: (client: unknown) => Promise<T>): Promise<T>
  close(): Promise<void>
}

const isDemo = process.env.DEMO_PGLITE === '1'

/**
 * The Postgres schema this app owns.
 *
 * Required, not decorative: this database is shared with the studio app, whose
 * Prisma models live in `public` and include their own `Photo`, `Album` and
 * `Favorite`. Two products, two schemas, one database — no table-name collision
 * is possible, and neither app can accidentally read the other's rows.
 *
 * Every connection gets `search_path=trip_album,public`, so the migrations and
 * queries can stay unqualified while still resolving inside it.
 */
export const APP_SCHEMA = process.env.DB_SCHEMA || 'trip_album'

function schemaFromConnectionString(connectionString: string | undefined): string {
  if (!connectionString) return APP_SCHEMA
  try {
    const params = new URL(connectionString).searchParams
    const fromParams = params.get('schema') ?? params.get('search_path')
    if (fromParams) return fromParams.split(',')[0]!.trim()
  } catch {
    // a malformed URL is the pool's problem to report, not ours
  }
  return APP_SCHEMA
}

/* ------------------------------- pg ---------------------------------- */

async function pgBackend(): Promise<Backend> {
  const { Pool } = await import('pg')

  const raw = process.env.DATABASE_URL
  let connectionString = raw
  try {
    if (raw) {
      const url = new URL(raw)
      if (url.hostname.endsWith('pooler.supabase.com')) {
        url.port = '6543'
        url.searchParams.set('pgbouncer', 'true')
        if (!url.searchParams.has('connection_limit')) url.searchParams.set('connection_limit', '4')
      }
      connectionString = url.toString()
    }
  } catch {
    connectionString = raw
  }

  // `options` is a libpq startup parameter, so it survives the pooler and needs
  // no per-query prefix. The explicit `public` fallback is what keeps extensions
  // (gen_random_uuid is in pg_catalog, but others are not) resolvable.
  const unsafeSchema = schemaFromConnectionString(connectionString)
  if (!/^[a-z_][a-z0-9_]*$/.test(unsafeSchema)) {
    throw new Error(`refusing an unsafe schema name: ${unsafeSchema}`)
  }

  const pool = new Pool({
    connectionString,
    options: `-c search_path=${unsafeSchema},public`,
    max: Number(process.env.PGPOOL_MAX ?? 4),
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 10_000,
    ssl: connectionString?.includes('supabase') ? { rejectUnauthorized: false } : undefined,
  })

  return {
    async query<T extends Row>(text: string, params: unknown[], client?: unknown): Promise<T[]> {
      const runner = (client as PoolClient | undefined) ?? pool
      const res = await runner.query<T>(text, params as never[])
      return res.rows
    },
    async transaction<T>(fn: (client: unknown) => Promise<T>): Promise<T> {
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        const out = await fn({
          query: <R extends Row>(text: string, params: unknown[] = []) =>
            client.query<R>(text, params as never[]),
          exec: async (text: string) => {
            await client.query(text)
          },
        })
        await client.query('COMMIT')
        return out
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {})
        throw err
      } finally {
        client.release()
      }
    },
    close: () => pool.end(),
  }
}

/* ------------------------------ pglite -------------------------------- */

async function pgliteBackend(): Promise<Backend> {
  const { PGlite } = await import('@electric-sql/pglite')
  const dataDir = process.env.DEMO_PGDIR ?? './demo/pgdata'
  const instance = new PGlite(dataDir)

  // The same search_path production uses. Without this the demo would pass
  // against `public` and production would fail against `trip_album`, which is
  // precisely the divergence the demo exists to prevent.
  await instance.exec(`create schema if not exists ${APP_SCHEMA}`)
  await instance.exec(`set search_path to ${APP_SCHEMA}, public`)

  // PGlite is a single connection. Serialise everything through one chain so a
  // page render can never interleave statements into another request's
  // transaction.
  let chain: Promise<unknown> = Promise.resolve()
  function serialise<T>(fn: () => Promise<T>): Promise<T> {
    const run = chain.then(fn, fn)
    chain = run.catch(() => {})
    return run
  }

  const run = async <T extends Row>(text: string, params: unknown[]): Promise<T[]> => {
    const res = await instance.query<T>(text, params as never[])
    return res.rows
  }

  return {
    query: (text, params) => serialise(() => run(text, params)),
    transaction: (fn) =>
      serialise(async () => {
        await instance.exec('BEGIN')
        try {
          const out = await fn({
            query: <R extends Row>(text: string, params: unknown[] = []) =>
              instance.query<R>(text, params as never[]),
            exec: async (text: string) => {
              await instance.exec(text)
            },
          })
          await instance.exec('COMMIT')
          return out
        } catch (err) {
          await instance.exec('ROLLBACK').catch(() => {})
          throw err
        }
      }),
    close: () => instance.close(),
  }
}

/* ------------------------------ facade -------------------------------- */

const globalForDb = globalThis as unknown as { backend?: Promise<Backend> }

function backend(): Promise<Backend> {
  if (!globalForDb.backend) {
    globalForDb.backend = isDemo ? pgliteBackend() : pgBackend()
  }
  return globalForDb.backend
}

export async function query<T extends Row>(text: string, params: unknown[] = []): Promise<T[]> {
  return (await backend()).query<T>(text, params)
}

export async function queryOne<T extends Row>(text: string, params: unknown[] = []): Promise<T | null> {
  const rows = await query<T>(text, params)
  return rows[0] ?? null
}

export async function transaction<T>(fn: (client: DbClient) => Promise<T>): Promise<T> {
  return (await backend()).transaction(fn as (client: unknown) => Promise<T>)
}

export async function closeDb(): Promise<void> {
  if (globalForDb.backend) {
    await (await globalForDb.backend).close()
    globalForDb.backend = undefined
  }
}

/** Postgres unique violation (23505) — the mechanism behind every idempotent write. */
export function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: string }).code === '23505'
}

/** bigint and count() come back as strings; numbers for the read model. */
export function num(value: unknown): number {
  const n = Number(value ?? 0)
  return Number.isFinite(n) ? n : 0
}
