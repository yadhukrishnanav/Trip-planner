-- 002: albums move from "parsed from captions" to "curated by the admin".
--
-- The trip is now a single chronological stream. Photos arrive uncategorised and
-- sorted by capture date; grouping is a deliberate admin action afterwards.
--
-- `album` is a first-class table so that a group of photos can be shared as a
-- link on its own, with its own visibility rules, without exposing the rest of
-- the trip.

create table if not exists album (
  id               uuid primary key default gen_random_uuid(),
  trip_id          uuid not null references trip(id) on delete cascade,
  title            text not null,
  -- short, unguessable, URL-safe slug used by the public share link
  share_slug       text not null unique,
  description      text not null default '',
  -- null = open to anyone with the link; set = passphrase required
  passphrase_hash  text,
  is_public        boolean not null default true,
  -- null = never expires
  expires_at       timestamptz,
  cover_photo_id   uuid,
  sort_order       int not null default 0,
  created_at       timestamptz not null default now()
);
create index if not exists album_trip_idx on album (trip_id, sort_order);
create index if not exists album_slug_idx on album (share_slug);

-- A photo belongs to at most one album. Nullable: uncategorised is the default
-- state, which is what makes the admin triage screen meaningful.
alter table photo add column if not exists album_id uuid references album(id) on delete set null;
create index if not exists photo_album_idx on photo (album_id);

-- One active session per share link, so a passphrase is asked once per device.
create table if not exists album_session (
  id           uuid primary key default gen_random_uuid(),
  album_id     uuid not null references album(id) on delete cascade,
  -- hash of the cookie value, never the value itself
  token_hash   text not null unique,
  expires_at   timestamptz not null,
  created_at   timestamptz not null default now()
);
create index if not exists album_session_album_idx on album_session (album_id);

-- Admin auth: single shared credential for the trip owner, stored as a scrypt
-- hash. Not a bare sha256 — this is the account that can delete every photo.
create table if not exists admin_user (
  id           uuid primary key default gen_random_uuid(),
  email        text not null unique,
  pass_hash    text not null,
  created_at   timestamptz not null default now()
);

create table if not exists admin_session (
  id           uuid primary key default gen_random_uuid(),
  token_hash   text not null unique,
  expires_at   timestamptz not null,
  created_at   timestamptz not null default now()
);
create index if not exists admin_session_expiry_idx on admin_session (expires_at);
