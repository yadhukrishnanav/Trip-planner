#!/usr/bin/env bash
# Puts the gallery app into a clone of the Trip-planner repo, on a branch, without
# needing push access to anything but your own fork.
#
#   ./scripts/apply-to-planner.sh /path/to/Trip-planner
#
# It is deliberately boring: copy files, add two small config files, commit, and
# print the push command. It does not push, does not touch `main`, and refuses to
# run if `gallery/` already exists — a re-run should be a decision, not a surprise.
#
# What it writes at the repository root:
#   .gitignore   the gallery's build output and local database are inside its own
#                subtree, but Vercel's "skip unaffected builds" reads the ROOT
#                ignore file, so it must be there
#   _config.yml  excludes gallery/ from the Jekyll build that publishes the
#                planner to GitHub Pages (otherwise the app's .ts sources are
#                served as public static files)
set -euo pipefail

TARGET="${1:-}"
if [ -z "$TARGET" ]; then
  echo "usage: $0 /path/to/Trip-planner" >&2
  exit 1
fi
if [ ! -d "$TARGET/.git" ]; then
  echo "$TARGET is not a git repository" >&2
  exit 1
fi
if [ ! -f "$TARGET/index.html" ] || [ ! -f "$TARGET/trip.json" ]; then
  echo "$TARGET does not look like the Trip-planner repo (no index.html / trip.json)" >&2
  exit 1
fi
if [ -e "$TARGET/gallery" ]; then
  echo "$TARGET/gallery already exists — remove it first if you mean to replace it" >&2
  exit 1
fi

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BRANCH="${BRANCH:-merge-gallery}"

echo "→ checking out $BRANCH in $TARGET"
cd "$TARGET"
git checkout -q -B "$BRANCH"

echo "→ copying the app to gallery/"
mkdir -p gallery
# Everything except git metadata and local build state. rsync is not guaranteed to
# exist, so use tar with an explicit exclude list.
( cd "$HERE" && tar -cf - \
    --exclude=.git \
    --exclude=node_modules \
    --exclude=.next \
    --exclude=demo/pgdata \
    --exclude=demo/storage \
    --exclude=tmp \
    --exclude=tsconfig.tsbuildinfo \
    . ) | ( cd gallery && tar -xf - )

cat > .gitignore <<'EOF'
# The gallery app lives in gallery/. Its own .gitignore covers its subtree; this
# file exists because build tooling reads the ignore file at the repository root.
gallery/node_modules/
gallery/.next/
gallery/demo/pgdata/
gallery/demo/storage/
gallery/.vercel/
gallery/tmp/
gallery/tsconfig.tsbuildinfo
gallery/next-env.d.ts
EOF

cat > _config.yml <<'EOF'
# The planner is published to GitHub Pages, which runs Jekyll over this branch.
# The gallery is a Next app built and hosted elsewhere; without this, Jekyll would
# publish its TypeScript sources as browsable static files.
exclude:
  - gallery
EOF

git add -A
if git diff --cached --quiet; then
  echo "nothing to commit — gallery/ and configs were already in place"
else
  git -c user.name="$(git config user.name || echo gallery-merge)" \
      -c user.email="$(git config user.email || echo gallery-merge@local)" \
      commit -q -m "Add the album app under gallery/

The planner stays a static site at the repository root. The gallery is a Next app
deployed separately from this same repo (Vercel Root Directory: gallery).

- gallery/: album app — Telegram ingest, date grouping, admin curation, scoped
  share links, originals streamed from the archive
- _config.yml: excludes gallery/ from the GitHub Pages build
- .gitignore: build output for the gallery subtree, at the root where build
  tooling reads it

Trip.planner page links to it via trip.json photoAlbum → /from/<tripAlbumId>."
fi

echo
git --no-pager log --oneline -1
echo
cat <<EOF
Next:
  git push -u origin $BRANCH
  # then open a PR into main, or merge directly. Nothing is pushed yet.

After merging, set up the gallery on Vercel:
  Root Directory: gallery        Framework: Next.js
  Env: DATABASE_URL, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_BUCKET,
       NEXT_PUBLIC_SITE_URL, REVALIDATE_SECRET, CRON_SECRET,
       ORIGINALS_HOST, ORIGINAL_DOWNLOAD_SECRET

Then point the planner at it:
  node gallery/scripts/planner-link.mjs trip.json \\
    --album https://<your-app>.vercel.app \\
    --planner https://yadhukrishnanav.github.io/Trip-planner/
EOF
