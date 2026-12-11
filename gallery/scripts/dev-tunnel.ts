/**
 * `npm run dev:tunnel` — receive real Telegram updates on a laptop.
 *
 * Telegram will not deliver a webhook to localhost, so the loop is:
 *
 *   tunnel (public URL) ──► worker (localhost:8787) ──► local bot API / Telegram
 *
 * This script owns the boring, easy-to-get-wrong parts:
 *   · start the worker and wait for `/health` before registering anything;
 *   · open the tunnel and parse the URL out of its output;
 *   · register the webhook WITH the secret token, so random POSTs are refused;
 *   · on Ctrl-C, delete the webhook and kill both children.
 *
 * Registration is confirmed with getWebhookInfo rather than trusting setWebhook:
 * a tunnel that is up but registered with the wrong secret looks identical to a
 * bot that is simply ignoring you.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { tgCall } from '../src/lib/telegram'

const PORT = Number(process.env.WEBHOOK_PORT ?? 8787)
const SECRET = process.env.WEBHOOK_SECRET ?? ''

const children: ChildProcess[] = []

function log(msg: string) {
  console.log(`[dev:tunnel] ${msg}`)
}

async function waitForHealth(timeoutMs = 30_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/health`)
      if (res.ok) return true
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 500))
  }
  return false
}

/** Cloudflare's quick tunnel prints the URL on stderr, not stdout. */
function extractUrl(line: string): string | null {
  const match = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i.exec(line)
  return match ? match[0] : null
}

async function main() {
  if (!process.env.TELEGRAM_BOT_TOKEN) {
    log('TELEGRAM_BOT_TOKEN is empty — the worker will run, but no webhook can be registered.')
  }

  log(`starting worker on :${PORT}`)
  const worker = spawn('npx', ['tsx', 'src/ingest/worker.ts'], {
    stdio: ['ignore', 'inherit', 'inherit'],
    env: { ...process.env, WEBHOOK_PORT: String(PORT) },
  })
  children.push(worker)

  if (!(await waitForHealth())) {
    log('worker did not become healthy in 30s — aborting')
    await shutdown(1)
    return
  }
  log('worker healthy')

  log('opening tunnel (cloudflared)…')
  const tunnel = spawn('cloudflared', ['tunnel', '--url', `http://127.0.0.1:${PORT}`, '--no-autoupdate'], {
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  children.push(tunnel)

  let publicUrl: string | null = null
  const onChunk = (chunk: Buffer) => {
    const url = extractUrl(chunk.toString())
    if (url && !publicUrl) publicUrl = url
  }
  tunnel.stdout?.on('data', onChunk)
  tunnel.stderr?.on('data', onChunk)

  tunnel.on('error', () => {
    log('could not start cloudflared.')
    log('  install it: https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/')
    log('  or run `ngrok http ' + PORT + '` and register the URL by hand:')
    log('    curl "…/setWebhook" -d url=<public>/tg/webhook -d secret_token=$WEBHOOK_SECRET')
    void shutdown(1)
  })

  const deadline = Date.now() + 45_000
  while (!publicUrl && Date.now() < deadline) await new Promise((r) => setTimeout(r, 500))
  if (!publicUrl) {
    log('no tunnel URL appeared in 45s — aborting')
    await shutdown(1)
    return
  }

  const hookUrl = `${publicUrl}/tg/webhook`
  log(`tunnel up: ${publicUrl}`)

  if (!process.env.TELEGRAM_BOT_TOKEN) {
    log('no token, so the webhook was not registered. The URL above works if you set it yourself.')
    return
  }

  const set = await tgCall('setWebhook', {
    url: hookUrl,
    secret_token: SECRET || undefined,
    allowed_updates: ['message', 'edited_message', 'channel_post', 'edited_channel_post'],
    // A stale delivery from an earlier run would otherwise be retried forever.
    drop_pending_updates: true,
  })
  if (!set.ok) {
    log(`setWebhook failed: ${set.description ?? 'no response'}`)
    await shutdown(1)
    return
  }

  const info = await tgCall<{ url: string; pending_update_count: number }>('getWebhookInfo')
  if (info.result?.url !== hookUrl) {
    log(`webhook registered but Telegram reports "${info.result?.url ?? 'nothing'}" — check manually`)
  } else {
    log(`webhook registered: ${hookUrl}`)
  }

  log('post a photo to the chat. Ctrl-C to stop and remove the webhook.')
}

let closing = false
async function shutdown(code = 0) {
  if (closing) return
  closing = true

  if (process.env.TELEGRAM_BOT_TOKEN) {
    // Leave no webhook pointing at a dead tunnel: Telegram would queue updates
    // for a host that no longer exists, and they would arrive days later.
    await tgCall('deleteWebhook', {}).catch(() => {})
    log('webhook removed')
  }
  for (const child of children) child.kill('SIGTERM')
  await new Promise((r) => setTimeout(r, 500))
  for (const child of children) child.kill('SIGKILL')

  process.exit(code)
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => void shutdown(0))
}

main().catch(async (err) => {
  console.error(err)
  await shutdown(1)
})
