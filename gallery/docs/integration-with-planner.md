# Merging the gallery into Trip-planner

One repo, one deploy, one static planner at the root and the album app in
`gallery/`. `studio` is not touched — it keeps its own repo, its own database and
its own Telegram bot.

Rehearsed end to end before writing this, against a real clone of Trip-planner:

- merge with `--allow-unrelated-histories` → **no conflicts**
- `gallery/`: `npm ci` → 57 tests pass → `next build` succeeds → demo seeds
- `/from/<trip id>` → 307 → `/t/<slug>`, and back to the planner when there is no
  album yet

## Layout after the merge

```
Trip-planner/                  (the repo you keep)
├── index.html                 the static itinerary — unchanged
├── admin.html                 the static editor — unchanged
├── trip.json                  gains one key: photoAlbum
├── img/                       unchanged
├── .gitignore                 new at the root (see below)
└── gallery/                   the album app, self-contained
    ├── package.json, src/, migrations/, tests/, scripts/
    └── its own .gitignore (covers only its own subtree)
```

The planner stays a static site. The gallery is a Next app deployed separately from
the same repo — Vercel supports this directly with a **Root Directory** per
project.

## The merge

### Fastest path: one bundle

`gallery-merge.bundle` is a git bundle containing the whole app with its history
(three commits), already laid out under `gallery/`. You do not need a second
remote, or write access to anything:

```bash
git clone https://github.com/<you>/Trip-planner.git && cd Trip-planner
git checkout -b merge-gallery
git bundle unbundle ~/Downloads/gallery-merge.bundle      # writes refs/heads/gallery-merge
git checkout -b gallery-import FETCH_HEAD                 # or the ref it printed
git checkout merge-gallery
git merge --allow-unrelated-histories gallery-import      # no conflicts
git rm -r --cached . >/dev/null; git checkout -- .        # keep the working tree
```

If `bundle unbundle` is awkward, the simpler equivalent — same result, history
flattened into one commit — is in `scripts/apply-to-planner.sh`:

```bash
./scripts/apply-to-planner.sh /path/to/Trip-planner
```

That script copies the app to `gallery/`, writes the root `.gitignore` and the
`_config.yml` Jekyll needs, commits on a `merge-gallery` branch, and prints the
push command. It never pushes on its own.

### The git-remote route (if you have write access)

```bash
# 1. build a standalone copy of the album app (this directory is not a repo of its own)
node scripts/export-standalone.mjs --with-demo-images
cd ../trip-album-standalone

# 2. move the whole app under gallery/ and commit
mkdir -p gallery && git mv -k . gallery/ 2>/dev/null || true
# (simplest reliable form: move tracked files, then remove the emptied dirs)
for f in $(git ls-files); do git mv "$f" "gallery/$f"; done
mkdir -p gallery && git -c user.name=x -c user.email=x@y commit -qm "album app in gallery/"

# 3. merge into the planner
cd ../Trip-planner && git checkout -b merge-gallery
git remote add gallery ../trip-album-standalone
git fetch gallery main
git merge --allow-unrelated-histories --no-commit gallery/main
#   → "Automatic merge went well", no conflicts
git commit -m "Add the album app alongside the planner"
```

There is no history to reconcile: the two projects never shared a commit, and the
merge only adds a directory.

### The root `.gitignore` is required

`gallery/.gitignore` only covers its own subtree, and Vercel's *skip-unaffected-
builds* reads the repository root. Commit this at the top level:

```gitignore
gallery/node_modules/
gallery/.next/
gallery/demo/pgdata/
gallery/demo/storage/
gallery/.vercel/
gallery/tmp/
gallery/tsconfig.tsbuildinfo
gallery/next-env.d.ts
```

Verified: without it nothing leaked into git during a build and a demo seed, but a
root-level `.next/` in the build cache is exactly the kind of thing that breaks
unaffected-build detection later.

## The planner stays on GitHub Pages

Verified against the live repo: Pages is enabled, `build_type: legacy` (i.e.
Jekyll), source `main` at `/`, at
`https://yadhukrishnanav.github.io/Trip-planner/`. The merge does not change that —
`index.html`, `admin.html`, `trip.json` and `img/` are untouched at the root.

**But the gallery app cannot run there.** Pages serves static files only; the album
needs a Node server for server components, route handlers, cookies, and Postgres.
That is the whole reason it needs its own host.

Two consequences of putting a Next app inside a Jekyll-published repo:

**1. Jekyll will publish `gallery/` as junk.** `_config.yml` and `.nojekyll` are
both absent today, so Jekyll will copy `gallery/` into the public site — `.ts`
sources, `README.md`, example env — publicly browsable under
`/Trip-planner/gallery/...`. Nothing secret travels (`.env` files are excluded, and
`node_modules/` is gitignored), but it is untidy and it publishes the app source.
Add one file at the repository root:

```yaml
# _config.yml — the planner is a static site; the gallery is built elsewhere.
exclude:
  - gallery
```

That is also faster: Jekyll stops walking 80+ added files on every push.

**2. The repo is public, so the gallery's source becomes public too.** That is a
product decision, not a technical one. Note that GitHub Pages on the free plan
requires a public repo — so if you would rather keep the gallery's code private,
the planner loses Pages and needs a host of its own. Pick one:

| | Planner | Gallery |
| --- | --- | --- |
| Repo public (today) | GitHub Pages, free, unchanged | Vercel, free |
| Repo private | needs Vercel/Netlify too | Vercel, free |

## The Vercel setup

**Two Vercel projects, one repository.** Neither needs a build hook on the other.

| | Planner | Gallery |
| --- | --- | --- |
| Root Directory | `.` | `gallery` |
| Framework | Other (static) | Next.js |
| Build command | — (serves `index.html`) | `npm run build` |
| Env | none | `DATABASE_URL`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_BUCKET`, `NEXT_PUBLIC_SITE_URL`, `REVALIDATE_SECRET`, `CRON_SECRET`, `ORIGINALS_HOST`, `ORIGINAL_DOWNLOAD_SECRET` |

The gallery's `vercel.json` (keep-alive cron) must live in `gallery/` where the
Root Directory points, not at the repo root.

`NEXT_PUBLIC_SITE_URL` is the gallery's own URL (`https://<gallery>.vercel.app`),
not the planner's — it is used in bot replies and in outbound links, and the
planner is reached from `/from/<id>` rather than by this app linking to it.

## The link between them

The planner writes one key into `trip.json`, and the page renders it:

```json
"photoAlbum": {
  "url": "https://album.example.com/from/kolkata-odisha-2026?u=https%3A%2F%2Fplan.example.com",
  "label": "Photos from this trip",
  "note": "Albums from everyone in the group, shared by the organiser."
}
```

`gallery/scripts/planner-link.mjs` writes it:

```bash
node gallery/scripts/planner-link.mjs trip.json \
  --album https://album.example.com \
  --planner https://plan.example.com
```

Then `index.html` renders, wherever the itinerary links belong:

```js
if (trip.photoAlbum) {
  const a = document.createElement('a')
  a.href = trip.photoAlbum.url
  a.className = 'gallery-link'
  a.textContent = trip.photoAlbum.label
  document.querySelector('#gallery').append(a)
}
```

### `photoAlbum`, not `gallery`

`trip.json` **already has a `gallery` key** — eight hand-curated itinerary photos
(`ph-flowers`, `ph-jorasanko`, `ph-dakshi`…) with captions and alt text. It is
content, not a link, and writing the album URL over it would silently delete it.
The script refuses to touch that key and says so.

Two galleries in one page is also a product problem, not just a naming one: the
curated strip is the planner's editorial voice ("the photos from the plan"), the
album is everything the group posted. Keep them visually distinct — the strip
inside the itinerary, an album link as a destination.

### `tripAlbumId`

The album app resolves `/from/<id>` through `trip_album.trip.external_trip_id`.
Put the same value in `trip.json` as `tripAlbumId`:

```json
"tripAlbumId": "kolkata-odisha-2026"
```

The script refuses to invent one. An unlinked trip is a dead link, and a dead link
on a page people open on a train with no signal is worse than no link. Once set,
either side can change independently: re-rolling an album's share slug never
touches the planner, because the id is not the share slug.

The `?u=` value is where a traveller goes when the trip has no album yet — the
planner itself, so they land back on the itinerary rather than a gallery 404. Only
absolute `http(s)` URLs are honoured; anything else is ignored, because an open
redirect is a phishing primitive.

## After the merge: which Supabase schema

Studio stays on its own project, untouched. The gallery lives in **`Gallery+Trip`**
(`lijbtxytdvitberjmxtm`) under the `trip_album` schema — so this database is now
only ever the planner's data plus the album's, which is a much simpler trust
boundary than three products sharing `public`.

If the planner grows tables in this project later, keep them in `public` and leave
`trip_album` to the gallery. `004_trip_planner_link.sql` has the cross-schema
foreign key ready to enable once the planner's table and key type are settled.

## What the merge does not fix

- **The planner is still static.** Its page cannot ask the gallery "does this trip
  have photos yet?" at render time without a fetch. The `?u=` fallback is the
  cheap answer; a build-time fetch is the thorough one, and needs the album app
  reachable from the planner's build.
- **Two deploy targets, one repo.** A gallery commit redeploys the gallery; Vercel's
  Root Directory setting keeps the planner out of it, but only if the root
  `.gitignore` is in place so its build cache stays sane.
- **The album is still its own origin.** `album.example.com` and
  `plan.example.com` are different sites: no shared cookies, no shared session.
  That is deliberate — the album's admin cookie has no business on the planner.
