# Deploying this as its own project

Four resources, all separate from the `studio` repo: a GitHub repo, a Supabase
project, a Vercel project, and a Telegram bot plus a channel. None of them share
anything with the existing setup — not code, not a database, not a bot token.

The order matters, because each step produces a value the next one needs.

---

## 0. Get the code into its own repo

If this directory is still a subdirectory of another repo:

```bash
node scripts/export-standalone.mjs --with-demo-images
cd ../trip-album-standalone
```

That builds a sibling directory with a fresh git history, no local database, no
`node_modules`, and no real `.env`. Then push it:

```bash
gh repo create <you>/trip-album --private --source=. --push
```

**"Repository not accessible by integration" means the GitHub token is scoped to
one repo.** In that case create the repo in the browser — empty, no README, no
.gitignore — and then:

```bash
git remote add origin https://github.com/<you>/trip-album.git
git push -u origin main
```

---

## 1. Supabase project

Dashboard → New project. Pick the region nearest you (`ap-south-1` for India) and
save the database password somewhere real.

> **The free tier allows 2 active projects per organisation.** If you already have
> two, you must pause or delete one, or upgrade. Creating the third is refused —
> there is no way around it from an API or a script.

Then, with the project created:

```bash
# Connection string: Project Settings → Database → Connection pooling
# Use port 6543 (transaction pooler) and append ?pgbouncer=true
export DATABASE_URL='postgresql://postgres.<ref>:<password>@aws-…pooler.supabase.com:6543/postgres?pgbouncer=true'
npm run db:migrate
```

`db:migrate` applies `migrations/*.sql` once each, inside a transaction, and
records them in `schema_migration`. Re-running is a no-op.

**Create the storage bucket** — Supabase → Storage → New bucket, named
`trip-album`, **private**. The app creates it on first write too, but creating it
by hand means you see the failure immediately rather than during an upload.

You need three values for Vercel:

| Variable | Where |
| --- | --- |
| `DATABASE_URL` | the pooled string above |
| `SUPABASE_URL` | Project Settings → API → Project URL |
| `SUPABASE_SERVICE_ROLE_KEY` | Project Settings → API → `service_role` — **server only, never `NEXT_PUBLIC_`** |

Then create the organiser account:

```bash
npm run admin:create -- you@example.com 'a long passphrase'
```

It refuses anything under 12 characters, and running it again with the same email
resets the passphrase — which is also how you recover a lost one.

---

## 2. Vercel project

Import the new repo. Framework preset: Next.js, no build command changes.

Environment variables:

| Name | Value | Notes |
| --- | --- | --- |
| `DATABASE_URL` | pooled string | port **6543**, `?pgbouncer=true` |
| `SUPABASE_URL` | project URL | |
| `SUPABASE_SERVICE_ROLE_KEY` | service role key | server only |
| `SUPABASE_BUCKET` | `trip-album` | |
| `NEXT_PUBLIC_SITE_URL` | `https://<your-app>.vercel.app` | used in bot replies |
| `REVALIDATE_SECRET` | `openssl rand -hex 32` | |
| `CRON_SECRET` | `openssl rand -hex 32` | `/api/keep-alive` refuses to run without it |
| `ORIGINALS_HOST` | `https://ingest.<your-domain>` | step 3 |
| `ORIGINAL_DOWNLOAD_SECRET` | `openssl rand -hex 32` | **identical on the ingest host** |

**Do not put Telegram variables on Vercel.** The web app never talks to Telegram;
only the ingest host does. A token on Vercel is a token in a build log.

`vercel.json` already registers the daily keep-alive cron. Vercel sends
`Authorization: Bearer $CRON_SECRET` automatically when the variable exists.

### The free-tier pause

A free Supabase project pauses after a week without activity, and the album goes
dark. The daily cron is what prevents that. It is the only reason to keep the cron.

---

## 3. The ingest host

This is the one piece that cannot be serverless: it needs a persistent process and
a disk. Any small always-on box works — Fly.io, Railway, or a €4 VPS.

It runs two things:

```bash
# 1. the local bot API server — full-size originals, 2 GB files
docker run -d --restart always --name bot-api -p 8081:8081 \
  -e TELEGRAM_API_ID=... -e TELEGRAM_API_HASH=... -e TELEGRAM_LOCAL=1 \
  -v /data/bot-api:/var/lib/telegram-bot-api \
  tdlib/telegram-bot-api:latest --local

# 2. the worker — webhook + queue + original downloads
npm ci && npm run worker
```

Worker environment:

| Name | Value |
| --- | --- |
| `DATABASE_URL` | same pooled string as Vercel |
| `TELEGRAM_BOT_TOKEN` | from @BotFather |
| `BOT_API_BASE` | `http://127.0.0.1:8081` |
| `WEBHOOK_SECRET` | `openssl rand -hex 32` |
| `ORIGINAL_DOWNLOAD_SECRET` | **the same value as on Vercel** |
| `LOCAL_STORAGE_DIR` | only for the demo; production uses Supabase |
| `WEBHOOK_PORT` | `8787` |

Expose port 8787 over HTTPS (the worker serves `/tg/webhook` and `/dl/<id>`), then
point the bot at it. **The webhook must be registered against the local bot API
server, not api.telegram.org:**

```bash
curl "http://127.0.0.1:8081/bot$TELEGRAM_BOT_TOKEN/setWebhook" \
  -d "url=https://ingest.<your-domain>/tg/webhook" \
  -d "secret_token=$WEBHOOK_SECRET" \
  -d 'allowed_updates=["message","edited_message","channel_post","edited_channel_post"]'
```

---

## 4. Telegram: a fresh bot and a channel

**New bot** — @BotFather → `/newbot`. Use a name that is obviously this project
(`GoaAlbumBot`), so it never gets confused with the bot the `studio` repo uses.
Then:

- `/setprivacy` → **Disable**, if you want it to work in a group
- `/setjoingroups` → enabled

**New channel**, private. Add the bot as an **administrator** with:

- ✅ Post messages
- ✅ **Delete messages** ← without this, deleting a photo in the album cannot
  remove it from the archive, and the admin UI will say so
- ✅ Edit messages

Add yourself and the two-to-five people who will post.

**The channel is the archive; the group is intake.** `file_id`s belong to the chat
that produced them, so the archive must be a chat you own and will not delete. If
you want people to post from a group, run the bot in the group and treat the
channel as the copy you control — but note the current worker ingests from whichever
chat the webhook delivers, and `trip.chat_id` is a single column, so **one trip has
one ingest chat**. Pick the channel.

**Post as a document, not a photo,** if the original bytes matter: Telegram
re-compresses photos to about 1600px. A document keeps the file intact and still
gets a thumbnail.

Record the chat id: message @userinfobot, or look at
`https://api.telegram.org/bot<token>/getUpdates` after posting once. It starts with
`-100` for channels and supergroups.

---

## 5. First trip

```sql
insert into trip (slug, title, chat_id, time_zone)
values ('goa-2026', 'Goa 2026', -1001234567890, 'Asia/Kolkata');
```

Then:

1. Post a photo to the channel. Within a few seconds the worker ingests it — the
   trip page shows the photo, grouped under its capture date.
2. Sign in at `/admin`, paste the trip id, and triage.
3. Create an album, assign photos, press **Publish full size** (this generates the
   2000px copies — see the README for why that is a deliberate step).
4. Copy the share link and send it. Add a passphrase if it should not be forwardable.

---

## When something is wrong

| Symptom | Check |
| --- | --- |
| photo posted, nothing appears | worker logs; `npm run bot:check` from the ingest host |
| updates queued but never delivered | webhook URL and `secret_token`; `getWebhookInfo` shows `last_error_message` |
| "This group is not connected to a trip yet" | `trip.chat_id` does not match the chat the message came from |
| images broken after publishing | `DATABASE_URL` pointing at a Supabase project whose bucket/key are wrong |
| "deleted, N could not leave the archive" | the bot is not an admin with *Delete messages* in that chat |
| album dark after a quiet week | the keep-alive cron is not running, so the project paused |
| `Original` returns 503 | `ORIGINALS_HOST` / `ORIGINAL_DOWNLOAD_SECRET` unset — it fails closed on purpose |
| `Original` returns 403 | the token expired (10 minutes) or the secrets differ between hosts |
