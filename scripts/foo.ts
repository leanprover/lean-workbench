import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'

import {
  bindReadOnly,
  bwrapStdio,
  exe,
  existsAsync,
  getDbDir,
  getElanDir,
  getPackageSetsDir,
  type SCRIPT_STEPS,
  SETPRIV_BWRAP_ARGS,
  USER_GID,
  USER_UID,
} from '@leanprover/workbench-shared/node'
import { PrismaBetterSqlite3 } from '@prisma/adapter-better-sqlite3'
import path from 'path'
import * as toml from 'smol-toml'
import z, { ZodError } from 'zod'

import { PrismaClient } from '../src/prisma/generated/client.ts'
import { leanVersionCompare, STANDARD_TOOLCHAIN_ID_RE } from '@leanprover/workbench-shared'

/** We're only dealing with a restricted set of package names that avoid strange filesystem behavior:
Alphanumeric identifiers plus periods, hyphens, and underscores, excluding `.` and `..`, optionally surrounded by french quotes. */
export const zSafeLeanFilename = z.string().regex(/^(((?!\.\.?$)[A-Za-z0-9._-]+)|(«(?!\.\.?»$)[A-Za-z0-9._-]+)»)$/, {
  error: x => `name is not safe as a potential file or directory name: ${x.input}`,
})

/** Structure of lake manifest files that the Workbench is expected to handle. */
export const zLakeManifest = z.object({
  version: z.string().regex(/^1\.\d+\.\d+$/),
  lakeDir: z.literal('.lake').optional(),
  packagesDir: z.literal('.lake/packages').optional(),
  name: zSafeLeanFilename,
  packages: z.array(
    z.object({
      type: z.literal('git'),
      subDir: z.string().nullable(),
      scope: z.string().default(''),
      rev: z.string().regex(/^[0-9a-f]{40}$/),
      name: zSafeLeanFilename,
      manifestFile: z.string(),
      inputRev: z.string(),
      url: z.url(),
      configFile: z.string(),
      inherited: z.boolean(),
    }),
  ),
})
export type LakeManifest = z.infer<typeof zLakeManifest>

/** Create a TOML lakefile that matches the structure of a lake manifest closely enough that Lake won't try to update it.
Both inherited and direct packages will be explicitly required. */
function generateLakefileForManifest(manifest: z.infer<typeof zLakeManifest>) {
  return toml.stringify({
    name: '__manifest-build',
    // The reversed order appears to avoid some instances where lakefiles get rebuilt
    // That mostly matters pre-v4.31.0, where rebuilt lakefiles get written under the .lake/packages path
    require: manifest.packages.map(pack => ({ name: pack.name, git: pack.url, rev: pack.inputRev })).toReversed(),
  })
}

/** Spec: If a toolchain and manifest hash to the same value,
then `lake resolve-deps` for that toolchain + manifest + generated-toml should produce identical results.

Precondition: `toolchain` matches STANDARD_TOOLCHAIN_ID_RE. */
function hashDependencies(toolchain: string, manifest: z.infer<typeof zLakeManifest>) {
  const packages = manifest.packages.map<[string, unknown]>(obj => {
    // Inherited
    const { inherited: _inherited, inputRev: _inputRev, name, ...packageInfo } = obj
    return [name, Object.entries(packageInfo).toSorted(([a], [b]) => a.localeCompare(b))]
  })

  const canonical = { version: manifest.version, packages: packages }
  return createHash('sha256').update(toolchain).update(JSON.stringify(canonical)).digest('hex')
}

export function errorStr(e: unknown): string {
  if (e instanceof ZodError) {
    const n = e.issues.length
    return e.issues[0]!.message + (n === 1 ? '' : ` (+ ${n - 1} more error${n === 2 ? '' : 's'})`)
  }
  if (e instanceof Error) return e.message
  return String(errorStr)
}

// const [workDir, templateId, gitUrl, gitRev] = process.argv.slice(3) as [string, string, string, string]
const [workDir, templateId, gitUrl, gitRev] = [
  process.argv[3]!,
  'lait-starter',
  // 'https://github.com/gancherj/Lait-Starter',
  // 'https://github.com/robsimmons/temp-2026-12',
  // 'https://github.com/robsimmons/dusa',
  'https://github.com/PatrickMassot/GlimpseOfLean',
  'master',
]

const homeDir = path.join(workDir, 'home')
const repoDir = path.join(workDir, 'repo')
const overlayWorkDir = path.join(workDir, 'overlay-work')
const packageSetConstructionDir = path.join(workDir, 'package-set-construction')

export const setup = async () => {
  if (!gitRev) {
    throw new Error(`Not enough arguments`)
  }

  await fs.chmod(workDir, 0o0711)
  await fs.mkdir(repoDir, { recursive: true })
  await fs.chown(repoDir, USER_UID, USER_GID)
  await fs.mkdir(homeDir, { recursive: true })
  await fs.chown(homeDir, USER_UID, USER_GID)
  await fs.mkdir(overlayWorkDir)
  await fs.chown(overlayWorkDir, USER_UID, USER_GID)
}

export const onExit = async () => {
  await fs.rm(workDir, { recursive: true, force: true })
}

const packageConstructionArgs =
  // prettier-ignore
  [
    '--bind', path.join(packageSetConstructionDir, 'data'), '/work',
    '--ro-bind', path.join(packageSetConstructionDir, 'lean-toolchain'), '/work/lean-toolchain',
    '--ro-bind', path.join(packageSetConstructionDir, 'lake-manifest.json'), '/work/lake-manifest.json',
  ]

let toolchain: string
let manifest: z.infer<typeof zLakeManifest>
let manifestHash: string
let preexistingDependencies: boolean
let packagesOverlayDir: string
export const steps: SCRIPT_STEPS = [
  {
    title: 'Checking out project template',
    async go() {
      const args = ['--bind', repoDir, '/work']

      sandbox(['git', 'clone', '--', gitUrl, '.'], { args })
      sandbox(['git', 'checkout', gitRev], { args })
      sandbox(['git', 'submodule', 'update', '--init', '--recursive'], { args })
      sandbox(['rm', '-rf', '.git'], { args })
    },
  },
  {
    title: 'Reading lean-toolchain and lake-manifest.json',
    async go() {
      if (!(await fs.lstat(path.join(repoDir, 'lean-toolchain'))).isFile()) {
        throw new Error('lean-toolchain is not a file')
      }
      if (!(await fs.lstat(path.join(repoDir, 'lake-manifest.json'))).isFile()) {
        throw new Error('lake-manifest.json is not a file')
      }

      toolchain = await fs.readFile(path.join(repoDir, 'lean-toolchain'), { encoding: 'utf-8' }).then(str => str.trim())
      const availableToolchains = exe('elan', ['toolchain', 'list'], { stdio: 'capture' }).split('\n')
      if (!availableToolchains.includes(toolchain))
        throw new Error(`The toolchain used by this project is not available`)
      if (!STANDARD_TOOLCHAIN_ID_RE.test(toolchain))
        throw new Error(`The toolchain used by this project is not formatted like a standard Lean toolchain`)

      manifest = zLakeManifest.parse(
        JSON.parse(await fs.readFile(path.join(repoDir, 'lake-manifest.json'), { encoding: 'utf-8' })),
      )
    },
  },
  {
    title: 'Checking for preexisting package set',
    async go() {
      manifestHash = hashDependencies(toolchain, manifest)
      console.log(`lake-manifest.json's dependencies hash to ${manifestHash}`)
      if (await existsAsync(path.join(getPackageSetsDir(), manifestHash))) {
        preexistingDependencies = true
        packagesOverlayDir = path.join(getPackageSetsDir(), manifestHash, 'data')
        console.log(`An existing package set matches; skipping package set construction.`)
      } else {
        preexistingDependencies = false
        packagesOverlayDir = path.join(packageSetConstructionDir, 'data')
        await fs.mkdir(path.join(packageSetConstructionDir, 'data'), { recursive: true })
        await fs.chown(path.join(packageSetConstructionDir, 'data'), USER_UID, USER_GID)
        await fs.copyFile(path.join(repoDir, 'lean-toolchain'), path.join(packageSetConstructionDir, 'lean-toolchain'))
        await fs.copyFile(
          path.join(repoDir, 'lake-manifest.json'),
          path.join(packageSetConstructionDir, 'lake-manifest.json'),
        )
        await fs.writeFile(
          path.join(packageSetConstructionDir, 'data', 'lakefile.toml'),
          generateLakefileForManifest(manifest),
        )
      }
    },
  },
  {
    title: 'Downloading package dependencies',
    async go() {
      if (preexistingDependencies) return

      sandbox(['mkdir', '-p', '.lake/packages'], { args: packageConstructionArgs })
      sandbox(['lake', 'resolve-deps'], { args: packageConstructionArgs })
      if (manifest.packages.some(pack => pack.name.toLowerCase() === 'mathlib')) {
        // Lake needs a home dir for .cache when downloading Mathlib
        sandbox(['lake', 'exe', 'cache', 'get'], {
          args: ['--bind', homeDir, '/home/build', ...packageConstructionArgs],
        })
      }
    },
  },
  {
    title: 'Building package dependencies',
    async go() {
      if (preexistingDependencies) return
      sandbox(['lake', 'build', ...manifest.packages.map(pack => '@' + pack.name)], { args: packageConstructionArgs })
      await Promise.all([
        fs.unlink(path.join(packagesOverlayDir, 'lake-manifest.json')),
        fs.unlink(path.join(packagesOverlayDir, 'lakefile.toml')),
        fs.unlink(path.join(packagesOverlayDir, 'lean-toolchain')),
      ])

      if (!(await fs.lstat(path.join(packagesOverlayDir, '.lake'))).isDirectory())
        throw new Error(`.lake is not a directory`)
      if (!(await fs.lstat(path.join(packagesOverlayDir, '.lake', 'packages'))).isDirectory())
        throw new Error(`.lake/packages is not aan directory`)
      if ((await fs.readdir(packagesOverlayDir)).length !== 1)
        throw new Error('Dependency build left artifacts besides `.lake` in the root directory')
      if ((await fs.readdir(path.join(packagesOverlayDir, '.lake'))).length !== 1)
        throw new Error('Dependency build left artifacts besides `packages` in `.lake`')
    },
  },
  {
    title: 'Building package on top of dependencies',
    async go() {
      const rbMore =
        // prettier-ignore
        [
        '--overlay-src', packagesOverlayDir,
        '--overlay', repoDir, overlayWorkDir, '/work',
        ]

      sandbox(['lake', 'build'], { args: rbMore })
      exe('find', [overlayWorkDir])
      exe('echo', ['"hi"'])
      exe('find', [repoDir])
    },
  },
  {
    title: 'Storing package set',
    async go() {
      if (preexistingDependencies) return
      await fs.rename(packageSetConstructionDir, path.join(getPackageSetsDir(), manifestHash))
    },
  },
]

const elanDir = getElanDir()
const stdio = await bwrapStdio()
function sandbox(cmd: string[], opts?: { args?: string[] }) {
  exe(
    'setpriv',
    // prettier-ignore
    [
      ...SETPRIV_BWRAP_ARGS,
      ...bindReadOnly(elanDir),
      '--setenv', 'HOME', '/home/build',
      '--setenv', 'ELAN_HOME', elanDir,
      '--setenv', 'MATHLIB_NO_CACHE_ON_UPDATE', '1',
      '--setenv', 'PATH',  `${elanDir}/bin:/usr/local/bin:/usr/bin:/bin`,
      // Prevent Git from waiting for user input on a bad url (redundant)
      '--setenv', 'GIT_TERMINAL_PROMPT', '0',
      '--setenv', 'GIT_SSH_COMMAND', 'ssh -o BatchMode=yes',
      ...(opts?.args ?? []),
      '--chdir', '/work',
      '--', ...cmd,
    ],
    { stdio },
  )
}
