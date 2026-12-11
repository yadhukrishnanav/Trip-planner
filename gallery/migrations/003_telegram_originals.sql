-- 003: the album stops storing a second full-size library, and deletion starts
--      meaning something.
--
-- Context. A photo's bytes live in Telegram (free, up to 2 GB per file with a
-- local bot API server). Until now ingest ALSO wrote a 2000px copy of every
-- photo, ~200 KB each, which is what exhausted the free 1 GB before anyone had
-- even shared an album. From here on:
--
--   thumb  640px   always stored       ~39 KB   what the grid shows
--   web    2000px  only when published ~200 KB  what the lightbox shows
--   original       never stored        Telegram, streamed on demand
--
-- Two supporting facts had to become true first:
--
-- 1. A photo's Telegram coordinates are (chat_id, message_id). `photo` knew only
--    the message id, so it could not say WHICH chat to fetch from or delete in.
--    With a channel plus a group that is ambiguous, and the old
--    unique (trip_id, message_id) even rejected a channel post for colliding
--    with a group post that happened to share a message id.
-- 2. A delete is permanent. A row that is hidden is recoverable; a row that is
--    tombstoned must never be resurrected, not even by a replayed webhook or a
--    re-post of the same file.

alter table photo add column if not exists chat_id bigint;

-- Backfill from the trip, which is how every existing row was ingested.
update photo p
   set chat_id = t.chat_id
  from trip t
 where t.id = p.trip_id
   and p.chat_id is null;

-- Message ids are unique per chat, not per trip. Replace the old constraint
-- before anyone can point two chats at one trip.
alter table photo drop constraint if exists photo_trip_id_message_id_key;
create unique index if not exists photo_chat_message_idx on photo (chat_id, message_id);

-- Tombstone: deleted forever, but the row stays so a replay cannot re-create it
-- and so the admin can see what went. Distinct from `hidden`, which is a filter.
alter table photo add column if not exists tombstoned_at timestamptz;
create index if not exists photo_alive_idx on photo (trip_id, tombstoned_at);

-- `web_key` is '' until a web copy exists. Publish fills it in; the photo route
-- falls back to the thumb (and then to the original) when it is empty.
comment on column photo.web_key is '2000px derivative; empty until the album is published';
comment on column photo.thumb_key is '640px derivative; always present for a readable photo';

-- Lets the ingest host answer "may this download token be used" without a round
-- trip, and records when an original was last streamed (useful when a viewer
-- reports a broken file).
create table if not exists original_access_log (
  id         bigserial primary key,
  photo_id   uuid not null references photo(id) on delete cascade,
  at         timestamptz not null default now()
);
create index if not exists original_access_photo_idx on original_access_log (photo_id, at desc);
