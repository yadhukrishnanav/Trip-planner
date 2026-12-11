# Trip Album — product & technical spec

**Working name:** Trip Album (the `gallery/` app)
**One line:** members dump photos into a Telegram group; the group becomes a published, neatly ordered photo album on the web, grouped by **when each photo was taken**, curated into albums by an organiser, and shareable as scoped links.

Status: **built, then pivoted.** The app in `gallery/` implements this document
except where the pivot below says otherwise. §4 (Prisma), §5 and §6
still describe the superseded caption-grouping model and are kept as history
only.

> **Pivot (post-build).** Three rules changed after the first slice ran:
>
> 1. **Grouping is by capture date only.** Captions are stored verbatim and never
>    parsed; replies are never read. There is no title inference of any kind.
> 2. **An organiser curates albums** behind an admin login (`/admin`), and can
>    assign, hide, soft-delete and share. Implemented in `migrations/002`, not in
>    the Prisma schema in §4.
> 3. **A share link is scoped to one album** (`/s/<slug>`, optional passphrase,
>    optional expiry, revocable), and the album filter is applied in SQL. The
>    `/t/[slug]/s/[key]` route described below no longer exists. Chosen over
>    per-recipient magic links (identity for no gain) and signed URLs (leak on
>    forward, unrevocable).

Related review of the donor codebase: see the repo review (auth, storage, migrations, privacy findings) that preceded this document.

---

## 1. Decisions taken (and their consequences)

| # | Decision | Consequence |
|---|---|---|
| 1 | **Local Bot API server** (self-hosted, `--local`) | Originals arrive at full quality, up to **2000 MB** per file. Requires an always-on container with a disk, `api_id`/`api_hash` from my.telegram.org. Downloads become **local filesystem reads** — fast and free. |
| 2 | ~~Grouping: `#hashtag` first, first caption line as fallback~~ **superseded** | Replaced by date-only grouping plus admin-curated albums. A parser that guesses is a parser that misfiles. |
| 3 | **New repo**, app on Vercel, data on the connected Supabase | The web app stays serverless and cheap. **But** the bot API server + ingest worker cannot run on Vercel — they get their own small host. |
| 4 | **Spec first** | This document. Scaffold follows on approval, in a new repo. |

### The one tension, resolved

The chosen Telegram path needs a long-running process with a persistent volume. Vercel functions are short-lived and have no disk. Rather than compromise the ingest, the system is split into two deployables that share one database:

```
                 ┌──────────────── ALWAYS-ON INGEST HOST (small VPS / Fly / Railway) ───────────────┐
   Telegram ────►│  tdlib/telegram-bot-api  --local   (port 8081, volume /data)                      │
   (members)     │            │  forwards updates (http:// ok in --local mode)                        │
                 │            ▼                                                                        │
                 │  Worker: webhook → job row → EXIF → sharp variants → Supabase                       │
                 └───────────────┬──────────────────────────────────────┬──────────────────────────────┘
                                 │                                      │
                    originals stay in Telegram                web + thumb to Supabase Storage
                    (unlimited, free, 2 GB/file)             metadata to Supabase Postgres
                                 │                                      │
                                 │                                      ▼
                                 │                    ┌──────────── VERCEL (Next.js) ────────────┐
                                 └──cold fetch───────►│ /t/[slug]  album  ·  /t/[slug]/s/[key]  │
                                     (admin/print      │ /admin     studio-lite  ·  api routes   │
                                      only)            └─────────────────────────────────────────┘
                                                                   │
                                                       members open the link
```

Three properties fall out of this:

1. **Telegram is the originals archive, not just transport.** With `--local`, a bot can `getFile` any file up to 2 GB back out of the group. So originals never need paid storage — they live where members already put them. This is the same idea as the donor repo's "Telegram cold vault", but here it's free *and* lossless.
2. **The ingest host never serves traffic.** If it dies, albums stay online (they're served from Supabase); only new uploads queue up. Failure is degraded, not fatal.
3. **Vercel never talks to Telegram.** No 4.5 MB body limits, no 10 s timeouts, no webhook retries against a serverless function.

---

## 2. Telegram setup

### 2.1 Bot & group

1. `@BotFather` → `/newbot` → token.
2. `@BotFather` → `/setprivacy` → **Disable** (so the bot sees every message in the group, not just commands). Add the bot **after** disabling, or remove/re-add it — the setting is only read at join time.
3. Create the group, add the bot, optionally make it an admin (needed later for `deleteMessage` when an admin hides a photo).
4. Channels work too (bot must be an admin): post → album. Out of scope for v1 but the same code path.

### 2.2 Local Bot API server

```yaml
# deploy/ingest/docker-compose.yml
services:
  bot-api:
    image: tdlib/telegram-bot-api:latest
    restart: unless-stopped
    ports: ["127.0.0.1:8081:8081"]          # never expose publicly
    volumes: ["bot-api-data:/data"]
    environment:
      TELEGRAM_API_ID: ${TELEGRAM_API_ID}
      TELEGRAM_API_HASH: ${TELEGRAM_API_HASH}
    command: ["--local", "--api-id=${TELEGRAM_API_ID}", "--api-hash=${TELEGRAM_API_HASH}", "--dir=/data", "--http-port=8081"]
  worker:
    build: ./worker
    restart: unless-stopped
    depends_on: [bot-api]
    environment:
      BOT_API_BASE: http://bot-api:8081
      TELEGRAM_BOT_TOKEN: ${TELEGRAM_BOT_TOKEN}
      WEBHOOK_SECRET: ${WEBHOOK_SECRET}
      DATABASE_URL: ${DATABASE_URL}
      SUPABASE_URL: ${SUPABASE_URL}
      SUPABASE_SERVICE_ROLE_KEY: ${SUPABASE_SERVICE_ROLE_KEY}
      WEB_APP_URL: https://trip.example.com
      REVALIDATE_SECRET: ${REVALIDATE_SECRET}
```

**Register the webhook against the local server, not `api.telegram.org`:**

```bash
curl "http://127.0.0.1:8081/bot${TELEGRAM_BOT_TOKEN}/setWebhook" \
  -d "url=http://worker:8787/tg/webhook" \
  -d "secret_token=${WEBHOOK_SECRET}" \
  -d "allowed_updates=[\"message\",\"edited_message\",\"channel_post\",\"edited_channel_post\"]"
```

Notes that matter operationally:

- In `--local` mode `setWebhook` accepts plain `http://` and private hosts, so the update never needs to cross the public internet.
- `getFile` returns an **absolute path on the bot-api container's disk**; the worker must read it from the shared volume (mount `/data` read-only into the worker) or fetch it via `http://bot-api:8081/file/bot<token>/<path>`. Prefer the shared volume: no double copy.
- A webhook and `getUpdates` are mutually exclusive. The reconcile job (§5.6) must `deleteWebhook`, drain, then re-register.
- Size the volume for the trip: 30 members × 300 photos × 6 MB ≈ **54 GB** if you keep originals on disk. **Don't.** Download → hash → upload view tiers → record the Telegram `file_id`/`file_path` → delete the local copy. Keep the volume at ~10 GB and let Telegram hold the originals.
- One bot per trip group, or one bot serving many groups keyed by `chat.id` — the latter is strictly better and costs nothing (§4 uses `Trip.chatId`).

---

## 3. Product shape (v1)

### Member experience (zero new apps)

1. Someone creates the trip once: `/admin/new` → title, dates, optional passphrase → a **Telegram invite link** for the group + a **web link** (`trip.example.com/t/goa-2026`).
2. During the trip members post photos to the group, with captions like:

   ```
   #beachday Sunset at Vagator
   ```

   or just a caption, or nothing at all (= "Uncategorised"), or a reply to an earlier titled photo.
3. The bot replies once per batch (not per photo):

   > Added 6 photos → *Beach day*. View: trip.example.com/t/goa-2026/s/beachday

4. Anyone with the link sees the album: sections in **capture-time order**, a day-by-day timeline, tabs per title, uploader attribution, lightbox, download, share.

### Organiser experience

- Rename a title (`#beachday` → "Beach day"), merge two titles, hide/delete a photo, set the cover, toggle public/`noindex`, set a passphrase, reorder within a day.
- A "nothing arrived in 24 h" warning — by far the most useful alert for a live trip.

### Explicit non-goals for v1

Multi-tenant signup, native apps, video (listed as v2), live/real-time sync, AI tagging, facial recognition (privacy minefield), payments.

---

## 4. Data model

Prisma/Postgres. Two unique constraints — `TelegramUpdate.updateId` and `Photo.fileUniqueId` — are what make webhook retries and bot re-delivery harmless. The donor repo's uploader has no equivalent and can duplicate photos on a lost response; don't repeat that.

```prisma
model Trip {
  id            String    @id @default(uuid())
  slug          String    @unique                  // /t/goa-2026
  title         String
  description   String    @default("")
  chatId        BigInt?   @unique                  // Telegram group this trip listens to
  startsAt      DateTime?
  endsAt        DateTime?
  passphraseHash String?                           // null = open link
  isPublished   Boolean   @default(true)
  isIndexable   Boolean   @default(false)          // default: keep private albums out of search
  coverPhotoId  String?
  createdAt     DateTime  @default(now())
  members       Member[]
  photos        Photo[]
  albumKeys     AlbumKey[]
}

model Member {
  id          String   @id @default(uuid())
  tripId      String
  trip        Trip     @relation(fields: [tripId], references: [id], onDelete: Cascade)
  tgUserId    BigInt
  username    String   @default("")
  displayName String   @default("")                // organiser can override
  avatarUrl   String   @default("")
  role        Role     @default(MEMBER)
  createdAt   DateTime @default(now())
  reactions   Reaction[]
  @@unique([tripId, tgUserId])
  @@index([tripId])
}

enum Role { OWNER MEMBER }

model AlbumKey {                                   // "#beachday" -> "Beach day"
  id        String @id @default(uuid())
  tripId    String
  trip      Trip   @relation(fields: [tripId], references: [id], onDelete: Cascade)
  key       String                                 // normalised: lower, no '#'
  label     String
  sortOrder Int    @default(0)
  @@unique([tripId, key])
  @@index([tripId, sortOrder])
}

model TelegramUpdate {                             // idempotency ledger + job queue
  id          String    @id @default(uuid())
  updateId    BigInt    @unique
  kind        String                                 // message | edited_message | channel_post
  chatId      BigInt
  messageId   BigInt
  mediaGroupId String?
  payload     Json                                   // the raw update, for replay
  status      JobStatus @default(PENDING)
  attempts    Int       @default(0)
  nextRunAt   DateTime  @default(now())
  lastError   String    @default("")
  createdAt   DateTime  @default(now())
  @@unique([chatId, messageId])
  @@index([status, nextRunAt])
}

enum JobStatus { PENDING RUNNING DONE FAILED SKIPPED }

model Photo {
  id            String    @id @default(uuid())
  tripId        String
  trip          Trip      @relation(fields: [tripId], references: [id], onDelete: Cascade)
  albumKey      String    @default("")               // "" = uncategorised
  messageId     BigInt
  mediaGroupId  String?
  fileUniqueId  String    @unique                    // dedupe re-delivery
  fileId        String                               // Telegram file_id (delete/getFile)
  filePath      String    @default("")               // local bot-api path, for re-download
  memberId      String?
  caption       String    @default("")
  // ordering
  takenAt       DateTime                             // EXIF DateTimeOriginal > CreateDate > msg date
  takenAtSource String    @default("telegram")       // exif | exif-alt | telegram
  sortIndex     Int       @default(0)                // tie-breaker within takenAt
  // geometry
  width         Int       @default(0)
  height        Int       @default(0)
  orientation   Int       @default(1)
  bytes         BigInt    @default(0)
  // derived objects
  webKey        String
  thumbKey      String
  blurhash      String    @default("")
  // moderation
  hidden        Boolean   @default(false)
  deletedAt     DateTime?
  createdAt     DateTime  @default(now())
  reactions     Reaction[]

  @@unique([tripId, messageId])
  @@index([tripId, takenAt])
  @@index([tripId, albumKey, takenAt])
  @@index([tripId, hidden, deletedAt])
}

model Reaction {                                   // per-member, unlike the donor repo's
  id        String   @id @default(uuid())          // single shared favourites set
  photoId   String
  photo     Photo    @relation(fields: [photoId], references: [id], onDelete: Cascade)
  memberId  String
  member    Member   @relation(fields: [memberId], references: [id], onDelete: Cascade)
  kind      String   @default("heart")
  createdAt DateTime @default(now())
  @@unique([photoId, memberId, kind])
  @@index([photoId])
}

model RevalidateJob { id String @id @default(uuid())  tripId String  tag String  status JobStatus @default(PENDING)  @@index([status]) }
```

`BigInt` for Telegram ids: `chat_id` and `user_id` genuinely exceed 2³¹, and `Int` (32-bit) is a silent-overflow trap the donor schema already has for `sizeBytes`.

---

## 5. Ingest pipeline

### 5.1 Update handling

`POST /tg/webhook` behaves as a webhook should: **verify, record, return 200, do nothing else.**

1. Reject unless `X-Telegram-Bot-Api-Secret-Token` equals `WEBHOOK_SECRET` (403 otherwise).
2. Ignore updates whose `chat.id` matches no `Trip` → reply once with "I'm not set up for this group yet" (rate-limited) and stop.
3. Insert a `TelegramUpdate` row. A unique-violation on `updateId`/`(chatId,messageId)` means "already seen" → return 200 immediately. **This is the entire idempotency story.**
4. Enqueue and return.

The drainer (a small loop in the worker, or a Supabase-cron-equivalent `SELECT … FOR UPDATE SKIP LOCKED` every 5 s) claims jobs with backoff: 5 s, 15 s, 1 min, 5 min, 30 min, then `FAILED` + alert.

### 5.2 Media groups

A 10-photo album arrives as 10 separate updates sharing one `media_group_id`, spread over ~1–2 s. Handle it as a batch:

- First update of a group creates the batch; subsequent ones attach.
- Debounce **1.5 s after the last** update of the group before processing, then assign `sortIndex` 0..n−1 in `message_id` order.
- One bot reply per group, not ten. (Members will notice this; it's the difference between "useful bot" and "spam bot".)

### 5.3 Per-photo work

```
read update → getFile(file_id) → read local path (shared volume)
   → sha256 dedupe (same file posted twice by two members)
   → EXIF: DateTimeOriginal ?? DateTimeOriginal(SubSec) ?? CreateDate ?? message.date
   → sharp: metadata() for raw w/h + orientation
   → variants: web 2000px q82 · thumb 640px q72 · blurhash 4x3
   → upload web+thumb to Supabase Storage
   → INSERT Photo (unique fileUniqueId) ; on conflict → skip, mark DONE
   → delete the local original from /data
   → mark trip dirty for revalidation
```

The **original is never re-encoded** — it stays in Telegram untouched. Orientation is applied only to the derivatives (`sharp().rotate()`), and note that `rotate()` fixes pixels but not the reported `width`/`height`: read orientation from `metadata()` and swap the numbers before storing, or the album grid will render rotated tiles (the donor repo stores `meta.width/height` before `.rotate()`, which has exactly this bug).

### 5.4 Caption → title

```
normalise: trim, collapse whitespace, take first 1024 chars
1. if /(^|\s)#([\p{L}\p{N}_]{1,64})/u  →  key = lower($2)          [first hashtag wins]
2. else if first non-empty line ≤ 40 chars and has ≥ 2 letters  →  key = slugify(line)
3. else if message is a reply to a photo that has a key         →  inherit that key
4. else                                                          →  key = ""
```

Deterministic, explainable, and it never invents a title from a 500-word story. Store `caption` verbatim for display; store `albumKey` separately so renaming never mutates captions.

| Caption | Result |
|---|---|
| `#beachday Sunset at Vagator` | `beachday` → "Beach day" |
| `Beach day` | `beachday` (separators collapsed — see the edge case below) |
| `Finally here!! The flight was delayed 4 hours and the taxi driver…` | uncategorised (line > 40 chars) |
| *(no caption)* | uncategorised |
| hashtag on line 3 | hashtag wins — treated as metadata, not prose |

**Edge case worth deciding:** `#beachday` and `Beach day` normalise to different keys (`beachday` vs `beach-day`) unless you collapse separators. Recommend collapsing at lookup time (`beach-day` → `beachday`, label taken from first sighting) so hashtaggers and typers converge on one album. Otherwise you get two "Beach day" tabs and a support message. The same rule makes `#Sunset`, `#sunset` and `sunset` a single key — case-insensitive, always.

### 5.5 Edits and deletions

- `edited_message` → re-parse the caption, re-run rule §5.4, update `Photo.albumKey` and `caption`, revalidate. Cheap and reliable.
- `edited_channel_post` → same.
- **Deletions are not observable through the Bot API.** There is no `message_deleted` update for groups; you cannot learn that a member deleted their photo. Options, in order of honesty:
  1. Document it: "deleting in Telegram doesn't remove it from the album; the organiser can hide it in the admin." `hidden` exists for this.
  2. The organiser's admin panel can call `deleteMessage` (bot is admin) — that removes it from *both*.
  3. A nightly reconcile that re-checks `file_id` validity via `getFile` and marks the dead ones `deletedAt` — catches files purged from Telegram, not deliberate deletes.
  Do not promise automatic deletion in the UI. (This is the single most common false expectation in Telegram-to-web tools.)

### 5.6 Reconcile job (hourly)

`getUpdates` with the last offset, to catch anything the webhook missed while the worker was down; temporarily `deleteWebhook`, drain, re-register. Also: re-check `AlbumKey` labels, purge `DONE` updates older than 30 days, warn if no photo in 24 h during the trip window.

### 5.7 Revalidation

After a batch, `POST ${WEB_APP_URL}/api/revalidate?tag=trip:${slug}` with `x-revalidate-secret`. The album page is then rendered with `revalidateTag`/`revalidatePath` so it's static-fast but current within seconds. Never rebuild on every photo individually — coalesce per batch (the `RevalidateJob` table exists for this).

---

## 6. Photo quality, metadata, privacy

- **Quality:** originals untouched in Telegram; web 2000 px / q82 is what members browse; thumbs 640 px for grids. Nothing is upscaled (`withoutEnlargement`).
- **EXIF:** read `DateTimeOriginal` + `GPSLatitude/Longitude` + `Make/Model`. Store GPS only if the trip opts into the map view (§11) — otherwise **strip everything** from derivatives. Telegram already strips most EXIF from its compressed `photo` size, but with `--local` + documents the original preserves it, including location. A group trip album that leaks everyone's home coordinates is a real harm; make GPS opt-in per trip.
- **Default `isIndexable = false`** and `noindex` on `/t/[slug]` unless the organiser flips it. Group photos are not public content by default.
- **Consent:** one line in the bot's `/start` reply and on the album footer — "posting here adds your photo to the shared album; ask the organiser to remove anything." Not a substitute for getting consent, but it's the difference between defensible and not.
- **Passphrase** is scrypt-hashed (async `scrypt`, not `scryptSync` — the donor repo blocks the event loop on every gallery login) and exchanged for an httpOnly session cookie. Never put credentials in a query string.

---

## 7. Storage & cost

| Tier | Where | Size | When | Cost |
|---|---|---|---|---|
| Originals | **Telegram** (channel or group) | up to 2 GB/file | always | free |
| Thumb 640px | Supabase Storage | ~39 KB/photo | at ingest, always | 1 GB free ≈ **20,000 photos** |
| Web 2000px | Supabase Storage | ~200 KB/photo | only when an album is **published** | paid per published album |
| Metadata | Supabase Postgres | ~1 KB/photo | — | 500 MB free |
| Bandwidth | Supabase egress | — | — | 5 GB origin + 5 GB cached |

**This table is the correction to the original plan, and the reason matters.**
The earlier version assumed storing a web copy of every photo was affordable and
that egress would be the binding constraint. For a small album (2–5 viewers) the
opposite is true: egress is irrelevant, and *storage* is what runs out. A web copy
per photo costs ~1 GB at 5,000 photos — the entire free tier — before anyone has
opened an album.

So the tiers are now driven by intent rather than by ingest:

1. **Ingest stores a thumb and nothing else.** 39 KB is what the grid needs.
2. **Publishing an album generates its web copies** (`POST /api/admin/albums/:id/publish`),
   because that is the moment the album is about to be opened full-screen.
3. **Originals are never stored.** `?size=original` authorises the viewer, then
   redirects to a 10-minute signed URL on the ingest host, which streams straight
   from Telegram. Supabase is not in that path at all.

A 9,000-photo trip is therefore ~350 MB of thumbs, plus ~200 KB for each photo in
an album that was actually shared. There is no longer a scenario where a quiet trip
fills the tier.

**Egress, for when a link is shared widely:** the photo route sets `private,
max-age=300` for non-indexable trips, which means every tile is a function call and
an origin read. If a link ever goes to dozens of viewers, the fix is to mint a
per-album signed query parameter and return `s-maxage=604800, immutable`, so the CDN
absorbs repeats while the signature keeps each thumbnail scoped to its album. That
is deferred deliberately — at 2–5 viewers it buys nothing and adds a key to rotate.

---

## 8. Web app

### 8.1 Routes

| Route | Purpose | Render |
|---|---|---|
| `/` | landing + create trip (organiser only) | static |
| `/t/[slug]` | the album: timeline, title chips, grid | ISR + `revalidateTag('trip:slug')` |
| `/t/[slug]/s/[key]` | one title's album (shareable) | ISR, same tag |
| `/t/[slug]/p/[photoId]` | single-photo page (OG image, share target) | ISR |
| `/t/[slug]/unlock` | passphrase for protected albums | dynamic |
| `/o/[token]` | organiser dashboard (magic-link token, not a shared passcode) | dynamic |
| `/api/tg/webhook` | **not here** — lives on the ingest host | — |
| `/api/revalidate` | worker → app, secret-gated POST | — |
| `/api/photo/[id]` | serves web/thumb from Supabase with `private`/`public` cache rules | dynamic |

Unlike the donor repo — where home, gallery and admin are all `useState` views on `/` — every state here is a real URL. A client's album link must survive a refresh, a share, and a forward.

### 8.2 Album page layout
```
┌───────────────────────────────────────────────────────────┐
│  Goa 2026                        12 members · 1,842 photos│
│  3–9 Nov · Vagator                        [Share] [⋯]     │
├───────────────────────────────────────────────────────────┤
│  [ Everyone ] [ Beach day 412 ] [ Sunsets 96 ] [ Uncategorised 54 ] │
├───────────────────────────────────────────────────────────┤
│  Friday, 7 November                            · 128 photos│
│  ┌────┐┌────┐┌────┐┌────┐┌────┐                            │
│  │    ││    ││    ││    ││    │   masonry, natural aspect  │
│  └────┘└────┘└────┘└────┘└────┘   thumbs only until open    │
│  ...                                                       │
│  Saturday, 8 November                          · 214 photos│
│  ┌────┐┌────┐ ...                                          │
└───────────────────────────────────────────────────────────┘
```

- **Ordering:** `takenAt ASC`, then `sortIndex`. Not upload time — the whole value of the product is that a photo taken at 6:40 a.m. appears before one taken at 6:40 p.m. regardless of who posted when.
- Day headers are sticky; a right-edge month/day rail jumps between days (thumb-friendly).
- Grid uses `width`/`height` for `aspect-ratio` boxes → zero layout shift, and `loading="lazy"` with a `blurhash` placeholder.
- Lightbox: swipe on touch, `←`/`→`/`Esc` on desktop, preloads neighbours, download button, "by @arjun · 7 Nov, 6:42 pm", reaction toggle, deep-linkable via `history.replaceState` (state only, not a re-render).
- Infinite scroll with a 40-photo page (`?cursor=` boundary), because 1,800 photos in one DOM tree will melt a mid-range Android. No `?cursor=` in the visible URL — the lightbox and day rail carry the shareable state, so a pasted link never lands mid-scroll on a stale cursor.
- The donor repo's manual history-stack hack (and its long explanation of Next internals) disappears entirely — the browser handles navigation because the URLs are real.

### 8.3 Admin (`/o/[token]`)

Title rename/merge, photo hide/delete (with `deleteMessage`), cover pick, per-day reorder, member display names, passphrase, indexable toggle, untitled-photo triage ("42 uncategorised — assign"), CSV export, and "download all as zip" (streamed on-demand under 200 photos; background job + signed URL above that).

---

## 9. API contracts (web app)

```
GET  /api/t/[slug]?cursor=&limit=40&key=      → { trip, keys[], days[], photos[], nextCursor }
POST /api/t/[slug]/unlock   { passphrase }    → sets httpOnly cookie, { ok }
POST /api/reactions         { photoId, kind } → { active, count }   (cookie session, per member)
POST /api/revalidate?tag=    x-revalidate-secret  → { ok }
GET  /api/photo/[id]?size=thumb|web           → bytes, Cache-Control: public|private per visibility
GET  /api/t/[slug]/zip                        → stream | 202 + { jobId }
```

Every route validates input with **`zod`** (already a dependency in the donor repo's `package.json`, never actually used there). Every photo response sets `Cache-Control: private, max-age=300` for passphrase-protected trips and `public, max-age=31536000, immutable` only for genuinely public ones — the donor repo marks private client photos `public, immutable` for a year, which is a leak waiting for a shared proxy.

---

## 10. Feature catalogue (what we could add)

**P0 — the product doesn't exist without these**
Telegram ingest with idempotency · EXIF ordering · hashtag/first-line grouping · day timeline · title tabs · lightbox · responsive grid · shareable URLs · bot batch replies.

**P1 — the "feels finished" tier**
Uploader attribution & avatars · per-member hearts · zip download · per-photo permalink + OG card · passphrase · admin hide/reorder/merge · edit propagation · "nothing arrived" alert.

**P2 — differentiators**
Map view from GPS (opt-in) · comments under a photo · "best of" auto-curation by reactions · printed-photo-book export (PDF) · QR poster for the hotel lobby · video messages (needs ffmpeg poster frames + range streaming) · multi-trip index page · WhatsApp/Telegram share cards per title.

**Later**
Facial clustering (consent-heavy, avoid) · AI captions · offline PWA with upload queue · native members' app.

---

## 11. Build order with acceptance criteria

**Phase 0 — skeleton (2–3 days)**
New repo, Next.js + Prisma + Supabase wired, storage adapter seam, `docker-compose` for the ingest host, `/t/[slug]` rendering seeded data.
*Done when:* a seeded trip renders a day-grouped grid from a real browser, and `npm run build` fails on type errors (the donor repo's `ignoreBuildErrors: true` is the habit to leave behind).

**Phase 1 — ingest (3–5 days)**
Webhook + secret check + `TelegramUpdate` ledger, local bot API server, `getFile` → variants → Supabase, idempotent insert, batch detection, batch reply.
*Done when:* posting 10 photos to the test group produces 10 rows, one bot reply, correct EXIF order; **replaying the same webhook payload 50 times produces zero extra photos**; killing the worker mid-batch and restarting loses nothing.

**Phase 2 — album UX (3–4 days)**
Chips, day rail, lightbox with keyboard/swipe, pagination, per-photo permalink + OG, share sheet, zip.
*Done when:* 2,000 photos scroll at 60 fps on a mid-range Android, and a shared link unfurls with the right photo and title.

**Phase 3 — organiser tools (2–3 days)**
Magic-link dashboard, rename/merge, hide/delete, cover, passphrase, indexable, edit propagation, alerts.
*Done when:* renaming a title updates every URL and chip without touching photo captions; a hidden photo 404s everywhere within one revalidation.

**Phase 4 — hardening**
Load test at 10k photos, replay/chaos test on the queue, backup + restore drill (Postgres PITR + Storage inventory), rate limits on `/unlock` and reactions, `robots`/`noindex` audit, Sentry on both deployables.

---

## 12. Environment variables

```ini
# ingest host
TELEGRAM_API_ID=            # my.telegram.org
TELEGRAM_API_HASH=
TELEGRAM_BOT_TOKEN=
WEBHOOK_SECRET=
BOT_API_BASE=http://bot-api:8081
DATABASE_URL=               # transaction pooler, port 6543
SUPABASE_URL=
SUPABASE_SERVICE_ROLE_KEY=
WEB_APP_URL=https://...
REVALIDATE_SECRET=

# vercel
DATABASE_URL=
SUPABASE_URL=
SUPABASE_SERVICE_ROLE_KEY=
REVALIDATE_SECRET=
SESSION_SECRET=             # signs unlock cookies
```

Both `.env.example` files get every key, and the README states which host needs which — the donor repo's `.env.example` omits four variables its own code reads, which is the exact failure that wastes a deploy cycle.

---

## 13. What to reuse from the studio repo, and what not to

**Reuse (port, then refactor):** the tiered `putObject`/`getObject`/`deleteObject` storage seam and its Supabase REST wrappers · `makeVariants` + `sharp` pipeline · `humanBytes` · the short-TTL read cache idea · the keep-alive/cron pattern · the deploy documentation's structure.

**Do not port:** the single-URL SPA · `?token=` photo URLs · `Album.passwordPlain` · sha256-as-bearer studio auth · `ignoreBuildErrors` / disabled ESLint · `prisma db push --accept-data-loss` as the deploy path (start with real `migrations/`) · the committed keystore/APK habit · the shared-favourites model · the untested-lets-ship habit (Phase 1's replay test is deliberate).

---

## 14. Open questions for you

1. **One bot for all trips, or one bot per group?** The spec assumes one bot, many groups, keyed by `chat.id`. Simpler to run, slightly harder to revoke per-trip.
2. **Organiser identity** — magic-link email, or a "first person to `/start` the bot in this group is the owner" rule? The latter is zero-friction and fits a trip.
3. **Default visibility** — I've assumed `noindex`, open-by-link. Should a trip be passphrase-protected by default?
4. **Video** — in scope for v1? Telegram video messages are common on trips, and with `--local` they're full quality, but they need ffmpeg, poster frames and range requests.
5. **Titles** — should the organiser be able to pre-create empty title tabs ("Beach day", "Sunsets") and let photos fall into them, or only create tabs from what members post?
6. **Hosting for the ingest box** — Fly.io (volume + cheap), Railway, or an existing VPS? This decides the deploy scripts.
