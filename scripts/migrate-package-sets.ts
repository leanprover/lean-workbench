/*
usage: node scripts/migrate-package-sets.ts [--dry-run]

One-time migration of package sets from one overlay layer per package (`create-tagged-lib.sh`):

    package-sets/<set>/packages.txt                     one directory name per line
    package-sets/<set>/<dir>/.lake/packages/<package>/  each listed <dir> was a lower layer

to the single `data` layer that project mounts now use (`create-template.ts`):

    package-sets/<set>/data/.lake/packages/<package>/

It only renames, so files keep their inodes and the overlay metadata in existing projects still refers to the right
files. It checks every package set before changing any, and stops if a listed directory contains anything besides
`.lake/packages`, if a set holds a directory that `packages.txt` doesn't list, or if two directories provide the
same package. A set is assembled in `data.migrating` and renamed to `data` once complete, so an interrupted run
never leaves a partial `data`; rerunning finishes it, and skips sets that are already migrated.

Run once, with the Workbench stopped, before starting the version that reads `data`:

    docker compose run --rm --entrypoint node lean-workbench /app/workbench/scripts/migrate-package-sets.ts
*/

import fs from 'node:fs/promises'
import path from 'node:path'

import { errorStr } from '@leanprover/workbench-shared'
import {
  assertRealDir,
  exe,
  existsAsync,
  getDataDir,
  getPackageSetsDir,
  mkUserDir,
} from '@leanprover/workbench-shared/node'

const LIST = 'packages.txt'
const DATA = 'data'
const STAGING = 'data.migrating'
const CACHE = 'cache'

function fail(message: string): never {
  console.error(message)
  process.exit(1)
}

const args = process.argv.slice(2)
if (args.some(arg => arg !== '--dry-run')) fail('usage: node scripts/migrate-package-sets.ts [--dry-run]')
const dryRun = args.length > 0
process.env['LEAN_WORKBENCH_DATA_DIR'] ??= '/data' // as in start.sh

const root = await fs
  .realpath(getDataDir())
  .catch(() => fail(`${getDataDir()} does not exist; set LEAN_WORKBENCH_DATA_DIR to the data directory`))
const mounts = (await fs.readFile('/proc/self/mountinfo', 'utf-8')).split('\n').map(line => line.split(' '))
const busy = mounts.find(f => f[f.indexOf('-') + 1] === 'overlay' && `${f[4]}/`.startsWith(`${root}/`))
if (busy) fail(`Project overlays are mounted (${busy[4]}, ...): stop the Workbench first.`)

interface Plan {
  setDir: string
  /** The listed directories that are still there, in `packages.txt` order */
  layers: string[]
  packages: number
}

const plans: Plan[] = []
/** Sets that already have the new layout but no `cache` directory */
const uncached: string[] = []
try {
  for (const name of (await fs.readdir(getPackageSetsDir())).sort()) {
    const plan = await planSet(path.join(getPackageSetsDir(), name))
    if (plan) plans.push(plan)
    else if (!(await existsAsync(path.join(getPackageSetsDir(), name, CACHE)))) uncached.push(name)
    else console.log(`${name}: already has the new layout`)
  }
} catch (err) {
  fail(`No package set was changed: ${errorStr(err)}`)
}

for (const plan of plans) {
  const name = path.basename(plan.setDir)
  const summary = (await existsAsync(path.join(plan.setDir, DATA)))
    ? `remove the ${LIST} that an interrupted run left`
    : `move ${plan.packages} packages into ${DATA}`
  if (dryRun) {
    console.log(`${name}: would ${summary}`)
    continue
  }
  try {
    await migrate(plan)
  } catch (err) {
    fail(`${name}: migration stopped, rerun to finish it: ${errorStr(err)}`)
  }
  console.log(`${name}: did ${summary}`)
}
for (const name of uncached) {
  const setDir = path.join(getPackageSetsDir(), name)
  if (!dryRun) await mkUserDir(path.join(setDir, CACHE))
  console.log(`${name}: ${dryRun ? 'would add' : 'added'} an empty ${CACHE}`)
}
if ((plans.length > 0 || uncached.length > 0) && !dryRun) exe('sync', [])

/** What migrating `setDir` takes, or `undefined` if it already has the new layout */
async function planSet(setDir: string): Promise<Plan | undefined> {
  await assertRealDir(setDir)
  const names = new Set(await fs.readdir(setDir))
  if (!names.has(LIST)) {
    if (names.has(DATA) && !names.has(STAGING)) return undefined
    throw new Error(`${setDir} has no ${LIST}, and no ${DATA} without ${STAGING}`)
  }

  // Read exactly as the old project mount did: split on newlines, drop empty lines
  const listed = (await fs.readFile(path.join(setDir, LIST), 'utf-8')).split('\n').filter(Boolean)
  const bad = listed.find(name => ['.', '..', LIST, DATA, STAGING].includes(name) || name.includes('/'))
  if (bad !== undefined) throw new Error(`${setDir}/${LIST} lists '${bad}', which this script cannot migrate`)
  if (new Set(listed).size !== listed.length) throw new Error(`${setDir}/${LIST} lists a directory more than once`)
  const unlisted = [...names].filter(name => ![LIST, DATA, STAGING, ...listed].includes(name))
  if (unlisted.length > 0) throw new Error(`${setDir} contains ${unlisted.join(', ')}, which ${LIST} does not list`)

  const layers = listed.filter(name => names.has(name)).map(name => path.join(setDir, name))
  if (names.has(DATA)) {
    // Interrupted after renaming `data.migrating` to `data`: only `packages.txt` is left
    if (names.has(STAGING) || layers.length > 0)
      throw new Error(`${setDir} has ${DATA}, but also ${STAGING} or directories listed in ${LIST}`)
  } else if (!names.has(STAGING) && layers.length < listed.length) {
    // (After an interrupted run, `data.migrating` holds the listed directories that are gone)
    const missing = listed.filter(name => !names.has(name))
    throw new Error(`${setDir}/${LIST} lists directories that do not exist: ${missing.join(', ')}`)
  }

  const sources = new Map<string, string>()
  for (const layer of names.has(STAGING) ? [path.join(setDir, STAGING), ...layers] : layers) {
    for (const name of await layerPackages(layer)) {
      const other = sources.get(name)
      if (other !== undefined) throw new Error(`${setDir}: both ${other} and ${layer} contain package ${name}`)
      sources.set(name, layer)
    }
  }
  return { setDir, layers, packages: sources.size }
}

/**
 * The packages in one old layer, which must hold nothing but `.lake/packages`.
 * An interrupted run can leave `.lake/packages` or `.lake` empty or missing, so those are accepted.
 */
async function layerPackages(layer: string): Promise<string[]> {
  let dir = layer
  for (const expected of ['.lake', 'packages']) {
    await assertRealDir(dir)
    const extra = (await fs.readdir(dir)).filter(name => name !== expected)
    if (extra.length > 0) throw new Error(`${dir} contains ${extra.join(', ')}, besides ${expected}`)
    dir = path.join(dir, expected)
    if (!(await existsAsync(dir))) return []
  }
  await assertRealDir(dir)
  return await fs.readdir(dir)
}

async function migrate({ setDir, layers }: Plan) {
  const staging = path.join(setDir, STAGING)
  if (!(await existsAsync(path.join(setDir, DATA)))) {
    let rest = layers
    if (!(await existsAsync(staging))) {
      // Reusing the first layer keeps the inodes of its `.lake` and `.lake/packages`
      if (layers[0] === undefined) await mkUserDir(staging)
      else await fs.rename(layers[0], staging)
      rest = layers.slice(1)
    }
    const target = path.join(staging, '.lake', 'packages')
    // Missing only after an interrupted run, or if the first layer had no packages
    for (const dir of [path.dirname(target), target]) if (!(await existsAsync(dir))) await mkUserDir(dir)
    for (const layer of rest) {
      const source = path.join(layer, '.lake', 'packages')
      for (const name of (await existsAsync(source)) ? await fs.readdir(source) : []) {
        // Checked before, so only a concurrent change gets here; `rename` would replace an empty directory
        if (await existsAsync(path.join(target, name))) throw new Error(`${target}/${name} appeared during migration`)
        await fs.rename(path.join(source, name), path.join(target, name))
      }
      for (const dir of [source, path.dirname(source), layer]) if (await existsAsync(dir)) await fs.rmdir(dir)
    }
    await fs.rename(staging, path.join(setDir, DATA))
  }
  await fs.unlink(path.join(setDir, LIST))
  // Last, so a rerun after an interruption never finds `cache` beside `packages.txt`
  await mkUserDir(path.join(setDir, CACHE))
}
