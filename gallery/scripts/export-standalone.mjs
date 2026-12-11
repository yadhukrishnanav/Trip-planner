#!/usr/bin/env node
/**
 * Makes this directory a standalone repository.
 *
 * It has been living as a subdirectory of the `studio` repo, which means it
 * inherits two things it should not keep: a git history that belongs to another
 * project, and a guess at whether the demo images are committed. This script
 * resolves both — it builds a fresh repo next to the current one, so nothing
 * here is modified in place and nothing is deleted.
 *
 *   node scripts/export-standalone.mjs [--with-demo-images]
 *
 * What it does NOT copy: node_modules, .next, any local database or storage,
 * real `.env` / `.env.local` files (only `.env.example` travels), and — unless
 * you ask — `demo/raw`, which is 1.7 MB of generator output that a clone can
 * regenerate with `npm run demo`.
 *
 * Afterwards:
 *   cd ../trip-album-standalone && git log --oneline   # one commit, clean root
 *   gh repo create <you>/trip-album --private --source=. --push
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'

const here = process.cwd()
const withDemoImages = process.argv.includes('--with-demo-images')
const target = path.join(path.dirname(here), `${path.basename(here)}-standalone`)

if (!fs.existsSync(path.join(here, 'package.json'))) {
  console.error(`Run this from the trip-album directory (looked in ${here}).`)
  process.exit(1)
}
if (fs.existsSync(target)) {
  console.error(`${target} already exists. Move or remove it first — this script never overwrites.`)
  process.exit(1)
}

/** Things that must never leave this machine, or must never be duplicated. */
const EXCLUDE = new Set([
  '.git',
  'node_modules',
  '.next',
  '.vercel',
  '.arena',
  'demo/pgdata',
  'demo/storage',
  'tsconfig.tsbuildinfo',
  'next-env.d.ts',
])

const skip = (rel) => {
  if (EXCLUDE.has(rel)) return true
  if (rel.startsWith('demo/pgdata/') || rel.startsWith('demo/storage/')) return true
  if (!withDemoImages && rel.startsWith('demo/raw/')) return true
  // Real credentials never travel. `.env.example` is documentation and does.
  if (/^\.env(\..+)?$/.test(rel) && !rel.endsWith('.example')) return true
  return false
}

function copy(dir, prefix = '') {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    if (skip(rel)) continue
    const from = path.join(dir, entry.name)
    const to = path.join(target, rel)
    if (entry.isDirectory()) {
      fs.mkdirSync(to, { recursive: true })
      copy(from, rel)
    } else if (entry.isFile()) {
      fs.mkdirSync(path.dirname(to), { recursive: true })
      fs.copyFileSync(from, to)
    }
  }
}

console.log(`copying ${here} → ${target}`)
fs.mkdirSync(target, { recursive: true })
copy(here)

// A repo of its own, with one honest commit rather than another project's log.
const git = (...args) =>
  execFileSync('git', args, { cwd: target, stdio: 'pipe', encoding: 'utf8' }).trim()

git('init', '-q', '-b', 'main')
git('add', '-A')
git(
  '-c', 'user.name=Trip Album',
  '-c', 'user.email=trip-album@users.noreply.local',
  'commit', '-q', '-m',
  'Trip Album: Telegram as the free archive, albums curated behind an admin, scoped share links',
)

const files = git('ls-files').split('\n').filter(Boolean)
console.log(`\n${files.length} files committed, clean root, branch main`)
if (!withDemoImages) {
  console.log('demo/raw was left out; `npm run demo` needs it — pass --with-demo-images to include it.')
}
console.log(`
Next:
  cd ${target}
  npm install
  npm test                      # 56 tests, no credentials needed
  npm run demo && npm run dev:demo

  # then, once the repo is yours:
  gh repo create <you>/trip-album --private --source=. --push
`)
