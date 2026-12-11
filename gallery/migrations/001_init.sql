-- Trip Album — initial schema.
-- Plain SQL on purpose: every change is a reviewed file, applied with
-- `npm run db:migrate` or the Supabase SQL editor. No `db push`, no data loss
-- flags, no drift between environments.

-- gen_random_uuid() is built into Postgres 13+, so no pgcrypto needed.

create table if not exists trip (
  id              uuid primary key default gen_random_uuid(),
  slug            text not null unique,
  title           text not null,
  description     text not null default '',
  -- IANA zone used to interpret timezone-less EXIF timestamps
  time_zone       text not null default 'Asia/Kolkata',
  -- Telegram chat id. bigint: real chat ids overflow int4.
  chat_id         bigint unique,
  starts_at       timestamptz,
  ends_at         timestamptz,
  passphrase_hash text,
  is_published    boolean not null default true,
  -- default false: group photos are not public content unless the organiser opts in
  is_indexable    boolean not null default false,
  cover_photo_id  uuid,
  created_at      timestamptz not null default now()
);

create table if not exists member (
  id           uuid primary key default gen_random_uuid(),
  trip_id      uuid not null references trip(id) on delete cascade,
  tg_user_id   bigint not null,
  username     text not null default '',
  display_name text not null default '',
  avatar_url   text not null default '',
  role         text not null default 'MEMBER' check (role in ('OWNER','MEMBER')),
  created_at   timestamptz not null default now(),
  unique (trip_id, tg_user_id)
);
create index if not exists member_trip_idx on member (trip_id);

-- "#beachday" -> "Beach day". One row per normalised key, per trip.
create table if not exists album_key (
  id         uuid primary key default gen_random_uuid(),
  trip_id    uuid not null references trip(id) on delete cascade,
  key        text not null,
  label      text not null,
  sort_order int not null default 0,
  unique (trip_id, key)
);
create index if not exists album_key_trip_idx on album_key (trip_id, sort_order);

-- Webhook ledger AND job queue. The two unique constraints are the entire
-- idempotency story: a replayed update or re-delivered message cannot create a
-- second row, and therefore cannot create a second photo.
create table if not exists telegram_update (
  id             uuid primary key default gen_random_uuid(),
  update_id      bigint not null unique,
  kind           text not null,
  chat_id        bigint not null,
  message_id     bigint not null,
  media_group_id text,
  payload        jsonb not null,
  status         text not null default 'PENDING'
                 check (status in ('PENDING','RUNNING','DONE','FAILED','SKIPPED')),
  attempts       int not null default 0,
  next_run_at    timestamptz not null default now(),
  last_error     text not null default '',
  created_at     timestamptz not null default now(),
  unique (chat_id, message_id)
);
create index if not exists telegram_update_queue_idx on telegram_update (status, next_run_at);

create table if not exists photo (
  id             uuid primary key default gen_random_uuid(),
  trip_id        uuid not null references trip(id) on delete cascade,
  -- '' = uncategorised
  album_key      text not null default '',
  message_id     bigint not null,
  media_group_id text,
  -- Telegram's stable identity for a file: dedupes the same photo posted twice
  file_unique_id text not null unique,
  file_id        text not null,
  member_id      uuid references member(id) on delete set null,
  caption        text not null default '',
  -- ordering: EXIF capture time, falling back to the message date
  taken_at       timestamptz not null,
  taken_at_source text not null default 'telegram',
  sort_index     int not null default 0,
  width          int not null default 0,
  height         int not null default 0,
  bytes          bigint not null default 0,
  web_key        text not null default '',
  thumb_key      text not null default '',
  -- dominant colour as #rrggbb: the grid placeholder, so nothing shifts on load
  blur_color     text not null default '',
  duration_sec   int,
  poster_key     text not null default '',
  hidden         boolean not null default false,
  deleted_at     timestamptz,
  created_at     timestamptz not null default now(),
  unique (trip_id, message_id)
);
create index if not exists photo_trip_taken_idx on photo (trip_id, taken_at);
create index if not exists photo_trip_key_taken_idx on photo (trip_id, album_key, taken_at);
create index if not exists photo_visible_idx on photo (trip_id, hidden, deleted_at);

-- Per-member, not one shared favourites set for the whole album.
create table if not exists reaction (
  id         uuid primary key default gen_random_uuid(),
  photo_id   uuid not null references photo(id) on delete cascade,
  member_id  uuid not null references member(id) on delete cascade,
  kind       text not null default 'heart',
  created_at timestamptz not null default now(),
  unique (photo_id, member_id, kind)
);
create index if not exists reaction_photo_idx on reaction (photo_id);

-- Organiser magic links. Only the hash of the token is stored.
create table if not exists organiser_link (
  id         uuid primary key default gen_random_uuid(),
  trip_id    uuid not null references trip(id) on delete cascade,
  email      text not null,
  token_hash text not null unique,
  expires_at timestamptz not null,
  used_at    timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists organiser_link_trip_idx on organiser_link (trip_id);
