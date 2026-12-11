/**
 * Standalone ingest worker — runs on the always-on host next to the local bot
 * API server, never on Vercel.
 *
 *   · HTTP listener on WEBHOOK_PORT accepts the webhook from the local Bot API
 *     server, records the update, answers 200, and drains in the background.
 *   · A periodic tick catches anything left behind (crashed mid-batch, retry
 *     backoff elapsed, revalidation failed).
 *
 * Run: npm run worker
 */
import http from 'node:http'
import { drainQueue, recordUpdate } from './process'
import { handleDownload } from './downloads'
import type { TgUpdate } from '@/lib/telegram'

const PORT = Number(process.env.WEBHOOK_PORT ?? 8787)
const SECRET = process.env.WEBHOOK_SECRET ?? ''
const TICK_MS = Number(process.env.WORKER_TICK_MS ?? 5_000)

async function readBody(req: http.IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buf = Buffer.from(chunk as Buffer)
    size += buf.length
    if (size > 2 * 1024 * 1024) throw new Error('payload too large')
    chunks.push(buf)
  }
  return Buffer.concat(chunks).toString('utf8')
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ ok: true, at: new Date().toISOString() }))
    return
  }

  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`)

  // Originals leave the archive only through here, and only with a token the web
  // app minted after checking that this viewer may see this album.
  if (req.method === 'GET' && url.pathname.startsWith('/dl/')) {
    try {
      await handleDownload(req, res, url)
    } catch (err) {
      console.error('[worker] download failed:', err)
      if (!res.headersSent) res.writeHead(500).end()
    }
    return
  }

  if (req.method !== 'POST' || url.pathname !== '/tg/webhook') {
    res.writeHead(404).end()
    return
  }

  if (SECRET && req.headers['x-telegram-bot-api-secret-token'] !== SECRET) {
    res.writeHead(403).end()
    return
  }

  // Answer Telegram first: anything slower than a couple of seconds triggers a
  // retry storm that looks like a delivery problem but is really our own queue.
  try {
    const update = JSON.parse(await readBody(req)) as TgUpdate
    if (!update || typeof update.update_id !== 'number') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true, ignored: true }))
      return
    }
    const result = await recordUpdate(update)
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ ok: true, duplicate: result ? !result.created : true }))
  } catch (err) {
    console.error('[worker] webhook failed:', err)
    res.writeHead(500).end()
  }

  // Drain outside the response path. Errors are logged, never thrown into the
  // request lifecycle — the tick will pick the work up again.
  setImmediate(() => {
    drainQueue(20)
      .then((r) => {
        if (r.processed > 0) console.log(`[worker] processed ${r.processed} update(s)`)
      })
      .catch((err) => console.error('[worker] drain failed:', err))
  })
})

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[worker] webhook listening on 0.0.0.0:${PORT}`)
})

let running = false
setInterval(() => {
  if (running) return
  running = true
  drainQueue(20)
    .then((r) => {
      if (r.processed > 0) console.log(`[worker] processed ${r.processed} update(s)`)
    })
    .catch((err) => console.error('[worker] tick failed:', err))
    .finally(() => {
      running = false
    })
}, TICK_MS)

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    console.log(`[worker] ${signal} — closing`)
    server.close(() => process.exit(0))
  })
}
