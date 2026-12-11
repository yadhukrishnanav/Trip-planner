-- 004: a trip in the Trip-planner app now has an album here.
--
-- The two apps share one database but not one schema. Trip-planner owns
-- `public."Trip"` (or whatever it settles on); this app owns `trip_album.*`.
-- A cross-schema foreign key is the point of using one database instead of two:
-- the link cannot dangle, and deleting a trip is a decision the database makes
-- for you rather than something a script must remember to clean up.
--
-- If Trip-planner's table is not named or keyed as assumed below, change this
-- one file — nothing else in the app refers to it by name except
-- `external_trip_id`.

-- How a trip in the other app is addressed. Kept as text: the planner's keys are
-- opaque to this app, and its `trip.json` uses slugs rather than uuids.
alter table trip add column if not exists external_trip_id text;

-- One album per planner trip, and one planner trip per album. The partial unique
-- index means "unique among rows that actually have a link" — a plain unique
-- constraint would be fine too, but this documents the intent and allows an
-- unlinked album.
create unique index if not exists trip_external_idx
  on trip (external_trip_id)
  where external_trip_id is not null;

comment on column trip.external_trip_id is
  'Primary key of the trip in the planner app (public schema). Null = standalone album.';

-- Optional hard link, for when the planner's table exists and you want the
-- database to enforce it. Left commented out on purpose: naming another app's
-- table in a migration couples the deploy order, and the link is already useful
-- without it. Turn it on when the planner's schema is settled:
--
-- alter table trip
--   add constraint trip_external_fk
--   foreign key (external_trip_id) references public."Trip"(id)
--   on delete set null;
