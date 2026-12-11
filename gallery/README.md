# Trip Album

Everyone posts photos to one Telegram group. This turns them into a published
album — ordered and grouped by when each photo was **taken**. Captions are kept
verbatim and never parsed: the organiser curates albums in an admin screen
afterwards, and shares each one as a link that shows only that album.

> Status: working vertical slice. Ingest, date grouping, admin triage, scoped
> share links, tests and a runnable demo are in place.

```
Telegram group ──► local bot API server ──► worker (webhook + queue)
                                                   │
                            EXIF capture time · sharp variants · dedupe
                                                   │
                                     Postgres (Supabase) + web/thumb storage
                                                   │
                                     Next.js on Vercel ──► /t/[slug]
```

Originals are **never re-encoded and never stored by this app** — they stay in
Telegram, which holds up to 2 GB per file with a local bot API server. What we
store is deliberately minimal, because the free Supabase tier is 1 GB:

| Tier | Stored where | Size | When |
| --- | --- | --- | --- |
| thumb, 640px | Supabase | ~39 KB | at ingest, always |
| web, 2000px | Supabase | ~200 KB | when an album is **published** |
| original | Telegram only | up to 2 GB | streamed on demand |

The difference is not cosmetic. Storing a web copy per photo costs ~1 GB per
5,000 photos — the whole free tier — before anyone opens an album. Storing thumbs
plus only the published albums costs ~200 MB for the same trip.

## Run the demo (no credentials, no server)

```bash
npm install
npm run demo          # migrate + seed a sample Goa trip (PGlite + local disk)
npm run dev:demo      # http://localhost:3111
```

The seed prints three URLs, all live:

| Open | What it is |
| --- | --- |
| `/t/goa-2026` | the whole trip, grouped by capture date |
| `/s/beachdays` | an open share link (no passphrase) |
| `/s/sunsets26` | a share link behind the passphrase `vagator` |
| `/admin` | organiser login: `organiser@example.com` / `sunset-at-vagator` |

The demo runs on PGlite — real Postgres, compiled to wasm — so the page executes
the same SQL production does, not a mock. `npm run demo:reset` wipes and
re-seeds.

## Tests

```bash
npm test          # includes the ingest replay gate and the share-isolation suite
npm run typecheck # build fails on type errors by design
```

The cases worth knowing about, because they are the ones that bite in production:

| Test | Why it exists |
| --- | --- |
| replayed webhook creates no second photo | dedupe is the difference between a retry and a duplicate album entry |
| `2026:02:31` is rejected, not rolled over | a wrong date silently files photos under the wrong day |
| orientation 6 swaps width/height | phones store portraits rotated; storing raw metadata renders sideways tiles |
| a caption never creates an album, however it is written | grouping is an admin decision, and a parser that guesses is a parser that misfiles |
| a share link never returns a photo outside its album | the promise is scoped access, not a hidden button; the filter is in SQL |
| the same holds while paginating, and for an empty album | pagination must not widen the set it was scoped to |
| a session for one album does not unlock another | each album's cookie is checked against its own id |
| revoking or expiring a link returns 404 | not "forbidden" — the link should stop existing, not announce itself |
| deleting removes the row, the message and the objects | a delete that leaves the file one `file_id` away is not a delete |
| a refused archive delete still tombstones, and says so | the row must die even when the bot lost its rights |
| a re-post of a deleted file does not resurrect it | replay and re-upload are both ordinary traffic |
| publishing is idempotent, and one failure does not strand the album | it is a loop over someone's photos, so it will be interrupted |
| a download token dies with its expiry, its photo, or a rotated secret | it is the only thing standing between a URL and someone's original |
| day boundaries split at local midnight, not UTC | a 11:40pm photo belongs to *that* day |

## How sharing works

An album is a row with a `share_slug`; the link is `/s/<slug>`.

- **Scoped by `album_id` in SQL.** `loadPhotos` is the only read path, and it
  takes the album id from the server-side share row, never from the request. A
  recipient cannot see, guess or paginate to a photo outside the album.
- **Optional passphrase** (scrypt, per-album session cookie) and **optional
  expiry**. Revoking sets `is_public = false`; re-rolling replaces the slug and
  kills the old link everywhere.
- **Links that are off are absent, not broken.** The trip page only offers a pill
  for an album whose link currently works, and share pages carry `noindex`.
- **Nothing else is published to a recipient.** There is no "see the whole trip"
  link on a share page — that would defeat the scope.

## Publishing an album

Ingest writes a thumbnail. The 2000px copy is generated when you press **Publish
full size** in the admin album row, or:

```bash
curl -X POST "$SITE/api/admin/albums/$ALBUM_ID/publish" -b cookie.txt
```

It pulls each original from Telegram, writes one web copy, and skips whatever is
already done — so it is safe to re-run, and a photo that was unreachable when you
first tried gets picked up on the next run. Until an album is published, the
lightbox serves the thumbnail and says so in an `X-Served-Size` header.

**Download original** in the lightbox is a different path: the web app checks that
you may see *that album*, then redirects to a signed URL on the ingest host, which
streams the file straight out of Telegram. No original ever touches Supabase.

## Running against a real bot

A webhook needs a public host, which is why a laptop cannot receive one directly.
`npm run dev:tunnel` starts the worker and a Cloudflare tunnel and registers the
webhook for you, then tears it down on exit:

```bash
cp .env.example .env.local     # fill in TELEGRAM_BOT_TOKEN and TELEGRAM_TEST_CHAT
npm run dev:tunnel             # worker + tunnel + setWebhook
npm run bot:check              # in another terminal: does the bot see the chat?
```

Then post a photo to the chat. `npm run bot:check` is the thing to run when a
photo does not appear — it checks, in order: token, chat reachability, whether the
bot is an admin, whether it may delete, and whether the webhook is delivering.

The chat must be a **channel** or a group where the bot is an admin with *Delete
messages*. Post to a channel as a **document** if you want Telegram to keep the
original bytes — posting a photo re-compresses it to ~1600px.

For the local bot API server (full-size originals, 2 GB files), run it on your
machine and point `BOT_API_BASE` at it:

```bash
docker run -d --name bot-api -p 8081:8081 \
  -e TELEGRAM_API_ID -e TELEGRAM_API_HASH -e TELEGRAM_LOCAL=1 \
  -v ~/bot-api-data:/var/lib/telegram-bot-api tdlib/telegram-bot-api:latest --local
```

## Living inside the Trip-planner repo

This app is designed to sit in `gallery/` of the Trip-planner repo — planner at the
root as a static site, album as a Next app deployed from the same repo with a
Vercel Root Directory of `gallery`. Nothing is shared with the old `studio` repo.

The planner links to `/from/<its trip id>`, which redirects to the album for that
trip, and back to the planner when there is no album yet. The id is not a share
slug, so either side can change independently.

`docs/integration-with-planner.md` has the merge commands, the two-project Vercel
setup, why the link key is `photoAlbum` and not `gallery` (the planner already uses
that key for its curated strip), and the `.gitignore` the monorepo needs.

## Deploying it as its own project

This app is meant to live in its own repo, against its own Supabase project and
its own Telegram bot — nothing shared with any other project. `DEPLOY.md` is the
step-by-step runbook; `scripts/export-standalone.mjs` turns this directory into a
standalone repo with a clean history when it has been living inside another one:

```bash
node scripts/export-standalone.mjs --with-demo-images
```

## Production setup

1. **Database + storage** — a Supabase project. Run `npm run db:migrate` with `DATABASE_URL` set (applies `migrations/*.sql` once each, in a transaction). Create a private bucket; `web/` and `thumb/` live there.
2. **Ingest host** — one small always-on box (Fly, Railway, a VPS). It runs two containers: `tdlib/telegram-bot-api` in `--local` mode and this repo's worker. See `deploy/ingest/`.
3. **Web app** — Vercel. No Telegram credentials needed; it only reads Postgres and storage.
4. **Webhook** — register against the *local* bot API server, not `api.telegram.org`:

```bash
curl "http://127.0.0.1:8081/bot$TELEGRAM_BOT_TOKEN/setWebhook" \
  -d "url=http://worker:8787/tg/webhook" \
  -d "secret_token=$WEBHOOK_SECRET" \
  -d 'allowed_updates=["message","edited_message","channel_post","edited_channel_post"]'
```

Then create the trip row (`slug`, `title`, `chat_id` = the group's id, `time_zone`)
and post a photo to the group.

Then sign in at `/admin`, fill in the trip id once, and triage there: select
photos, assign them to an album, hide a bad shot, delete a duplicate. Hidden
photos are recoverable from the hidden view.

### How members use it

| They post | They get |
| --- | --- |
| a photo | a tile on the trip page, under the day it was **taken** |
| a caption | stored verbatim; it never creates or changes an album |
| a video | a poster-frame tile; the original stays in Telegram |

Grouping into albums is the organiser's job, not the caption's.

## Environment

Everything is in `.env.example`. Two rules:

- **Ingest host** needs the Telegram + bot API variables. **Vercel must not have them** — it never talks to Telegram.
- `DEMO_PGLITE=1` switches the database to the embedded demo instance. Never set it in production.

## Known limits (deliberate, documented)

- **Deleting in Telegram does not remove the photo from the album.** The Bot API emits no `message_deleted` event, for groups or channels, so a member's own deletion is invisible to us — the photo stays in the album until an admin deletes it here, which *does* reach the archive and storage. Spec §5.5.
- **The archive must be a place you control.** `file_id`s belong to the chat that produced them; if someone deletes the group, the originals are gone. Use one bot for many trips, but keep each trip's archive in a channel you own.
- **A free Supabase project pauses after a week of inactivity.** `vercel.json` runs `/api/keep-alive` daily; it refuses to run without `CRON_SECRET`.
- **Videos need `ffmpeg` on the ingest host.** Without it, video messages are skipped with a logged reason rather than half-ingested.
- **One admin account per deployment** (`admin_user`), created by the seed or by
  `scripts/`. Multi-organiser invitations are not built.
- Multi-trip, one bot: every group maps to a `trip.chat_id`. Unknown groups get one polite reply, not silence.
