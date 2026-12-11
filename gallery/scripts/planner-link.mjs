#!/usr/bin/env node
/**
 * Point the planner's trip page at this trip's gallery.
 *
 * The planner is a static site generated from `trip.json`, so "adding a link" is
 * really "putting a value into the data the page is built from". This script does
 * that one thing and nothing else.
 *
 *   node gallery/scripts/planner-link.mjs <path-to-trip.json> \
 *     --album https://album.example.com [--planner https://plan.example.com]
 *
 *     --album none                          → removes the link
 *     --planner (optional)                  → where a traveller goes if this trip
 *                                             has no album yet
 *
 * Two rules it enforces, because both are easy to get wrong by hand:
 *
 *  · The gallery key is NOT `gallery`. `trip.json` already uses `gallery` for the
 *    hand-curated itinerary photo strip, and overwriting it would silently delete
 *    content. The link goes in `photoAlbum`.
 *  · The id written is `tripAlbumId`, taken from the file if present. If it is
 *    missing, the script refuses rather than inventing one — the album app matches
 *    on `trip_album.trip.external_trip_id`, and a guessed id is a dead link.
 */
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'

const [, , file, ...rest] = process.argv
const albumFlag = rest.indexOf('--album')
const album = albumFlag >= 0 ? rest[albumFlag + 1] : undefined
const plannerFlag = rest.indexOf('--planner')
const planner = plannerFlag >= 0 ? rest[plannerFlag + 1] : undefined

if (!file || !album) {
  console.error('usage: planner-link.mjs <trip.json> --album <https://album.example.com | none>')
  process.exit(1)
}
if (!fs.existsSync(file)) {
  console.error(`no such file: ${file}`)
  process.exit(1)
}

const raw = fs.readFileSync(file, 'utf8')
const data = JSON.parse(raw)
const trip = data.trip ?? {}

// Refuse to clobber the curated strip. This is the whole reason for a new key.
if (album !== 'none' && Array.isArray(data.gallery) && !data.photoAlbum) {
  console.log(`note: trip.json already has a ${data.gallery.length}-item "gallery" (the itinerary strip).`)
  console.log('      the album link is written to "photoAlbum" and that strip is left alone.')
}

if (album === 'none') {
  if (data.photoAlbum) {
    delete data.photoAlbum
    trip.tripAlbumUrl = ''
    console.log('removed the album link')
  } else {
    console.log('no album link present; nothing to remove')
  }
} else {
  const base = album.replace(/\/+$/, '')
  if (!/^https?:\/\/[^/\s]+/.test(base)) {
    console.error(`--album must be an absolute http(s) URL, got: ${album}`)
    process.exit(1)
  }

  const id = data.tripAlbumId ?? trip.tripAlbumId
  if (!id) {
    console.error('trip.json has no "tripAlbumId".')
    console.error('Set it to the value stored in trip_album.trip.external_trip_id for this trip, then re-run.')
    process.exit(1)
  }

  // `u` sends a traveller back to the PLANNER when this trip has no album yet,
  // instead of leaving them on the gallery's 404. It is the planner's own URL, so
  // it must be passed explicitly — guessing it from the album's origin would
  // bounce people to the album they just failed to find.
  if (planner && !/^https?:\/\/[^/\s]+/.test(planner)) {
    console.error(`--planner must be an absolute http(s) URL, got: ${planner}`)
    process.exit(1)
  }
  const back = planner ? `?u=${encodeURIComponent(planner)}` : ''
  const url = `${base}/from/${encodeURIComponent(id)}${back}`
  data.photoAlbum = {
    url,
    label: 'Photos from this trip',
    note: 'Albums from everyone in the group, shared by the organiser.',
  }
  trip.tripAlbumUrl = url
  console.log(`album link → ${url}`)
}

data.trip = trip
fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n')
console.log(`written: ${path.relative(process.cwd(), file)}`)
