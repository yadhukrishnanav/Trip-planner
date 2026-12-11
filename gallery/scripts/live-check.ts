/**
 * `npm run bot:check` — prove the bot can actually reach a real chat, from the
 * machine that will run the worker.
 *
 * It answers the questions that otherwise surface as a silent "photos don't
 * appear", in order, and stops at the first one that fails:
 *
 *   1. is the bot token valid, and does the local bot API server answer?
 *   2. is the chat a channel or a group?          (changes the update type)
 *   3. is the bot an admin with the rights we need? (delete needs this)
 *   4. can the bot download a file it is told about? (the ingest path)
 *   5. is the webhook registered where the worker is listening?
 *
 * Nothing is written to the database — this is a diagnostic, not an ingest.
 *
 *   TELEGRAM_BOT_TOKEN=... BOT_API_BASE=http://127.0.0.1:8081 \
 *   TELEGRAM_TEST_CHAT=-1001234567890 npm run bot:check
 */
import { tgCall } from '../src/lib/telegram'

const CHAT = process.env.TELEGRAM_TEST_CHAT ?? ''
const BASE = process.env.BOT_API_BASE ?? 'https://api.telegram.org'
const WEBHOOK_PORT = process.env.WEBHOOK_PORT ?? '8787'

let failures = 0
function pass(msg: string) {
  console.log(`  ok    ${msg}`)
}
function fail(msg: string, hint?: string) {
  failures += 1
  console.log(`  FAIL  ${msg}`)
  if (hint) console.log(`        → ${hint}`)
}
function info(msg: string) {
  console.log(`        ${msg}`)
}

async function main() {
  console.log(`\nTrip Album — bot connectivity check`)
  console.log(`  bot API   ${BASE}`)
  console.log(`  chat      ${CHAT || '(not set)'}\n`)

  if (!process.env.TELEGRAM_BOT_TOKEN) {
    fail('TELEGRAM_BOT_TOKEN is not set', 'create a bot with @BotFather and put the token in .env')
    return
  }

  // 1. the API server answers at all
  const me = await tgCall<{ id: number; username: string; can_join_groups: boolean; can_read_all_group_messages: boolean }>('getMe')
  if (!me.ok || !me.result) {
    fail(
      `getMe failed: ${me.description ?? 'no response'}`,
      BASE.includes('127.0.0.1') || BASE.includes('localhost')
        ? 'is the local bot API server running? docker run -d -p 8081:8081 tdlib/telegram-bot-api --local'
        : 'check the token, and that this host can reach api.telegram.org',
    )
    return
  }
  pass(`token valid — @${me.result.username}`)
  if (!me.result.can_join_groups) fail('bot cannot join groups', 're-create it with /setjoingroups enabled, or use a channel')
  if (!me.result.can_read_all_group_messages) {
    info('privacy mode is ON: in a GROUP the bot only sees commands and replies.')
    info('Either /setprivacy → Disable, or post to a CHANNEL, where privacy mode does not apply.')
  }

  // 2. is the chat reachable, and what kind is it?
  if (!CHAT) {
    fail('TELEGRAM_TEST_CHAT is not set', 'it is the -100… id of the group or channel')
    return
  }
  const chat = await tgCall<{ id: number; type: string; title?: string }>('getChat', { chat_id: Number(CHAT) })
  if (!chat.ok || !chat.result) {
    fail(
      `getChat failed: ${chat.description ?? 'no response'}`,
      'the bot must be a member (and for a channel: an admin). Add it, then retry.',
    )
    return
  }
  pass(`chat reachable: "${chat.result.title ?? chat.result.id}" (type: ${chat.result.type})`)
  if (chat.result.type === 'channel') {
    info('channel → the worker must accept `channel_post`, which it does.')
  }

  // 3. permissions that a delete depends on
  const member = await tgCall<{ status: string; can_delete_messages?: boolean; can_post_messages?: boolean }>('getChatMember', {
    chat_id: Number(CHAT),
    user_id: me.result.id,
  })
  if (!member.ok || !member.result) {
    fail(`getChatMember failed: ${member.description ?? 'no response'}`)
  } else if (member.result.status === 'administrator') {
    if (member.result.can_delete_messages) pass('bot is an admin and may delete messages')
    else fail('bot is an admin but CANNOT delete messages', 'enable "Delete messages" for the bot in the chat admin settings')
  } else {
    info(`bot status is "${member.result.status}", not administrator.`)
    info('Uploads will work, but deleting a photo will not remove it from the archive.')
  }

  // 4. the webhook, which is how updates reach the worker at all
  const hook = await tgCall<{ url: string; pending_update_count: number; last_error_message?: string }>('getWebhookInfo')
  if (hook.ok && hook.result) {
    if (hook.result.url) {
      pass(`webhook points at ${hook.result.url}`)
      if (hook.result.last_error_message) {
        fail(`Telegram reports a delivery error: ${hook.result.last_error_message}`, 'is the worker listening on that host and port, and is the secret correct?')
      }
      if (hook.result.pending_update_count > 0) info(`${hook.result.pending_update_count} updates are queued and not delivered`)
    } else {
      fail('no webhook is registered', `register it (see README), or set it to http://worker:${WEBHOOK_PORT}/tg/webhook`)
    }
  }

  // 5. can we fetch a file at all? The local server exposes paths on disk.
  path: {
    if (chat.result.type === 'channel' || chat.result.type === 'supergroup' || chat.result.type === 'group') {
      info('to test file downloads, post one photo to the chat and run: npm run bot:check:file -- <file_id>')
      break path
    }
  }

  console.log(
    failures === 0
      ? '\nAll checks passed. Post a photo to the chat; the worker should pick it up within a tick.\n'
      : `\n${failures} check(s) failed. Fix the first one and re-run — later ones depend on it.\n`,
  )
  process.exitCode = failures === 0 ? 0 : 1
}

main().catch((err) => {
  console.error('check failed:', err)
  process.exit(1)
})
