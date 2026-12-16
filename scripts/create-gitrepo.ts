/*
usage: run-ts.mjs create-gitrepo WORK_DIR TEMPLATE_ID GIT_URL GIT_REV

example:
run-ts.mjs create-gitrepo /tmp/abcd new-template https://github.com/gancherj/Lait-Starter.git main

expects the following to exist:
 - $WORK_DIR/build/metadata.json
*/

import fs from 'node:fs/promises'
import path from 'node:path'

import { ALPHANUM_NAME_RE, STANDARD_TOOLCHAIN_ID_RE } from '@leanprover/workbench-shared'
import {
  assertIsDir,
  bindReadOnly,
  bwrapStdio,
  chownTree,
  exe,
  existsAsync,
  generateLakefileForManifest,
  getElanDir,
  getPackageSetsDir,
  getTemplatesDir,
  hashDependencies,
  readJson,
  type SCRIPT_STEPS,
  SETPRIV_BWRAP_ARGS,
  USER_GID,
  USER_UID,
} from '@leanprover/workbench-shared/node'
import z from 'zod'
import { zLakeManifest } from './foo.ts'
import * as toml from 'smol-toml'

const [workDir, templateId, gitUrl, gitRev] = process.argv.slice(3) as [string, string, string, string]
const repoDir = path.join(workDir, 'repo')
const packageSetDir = path.join(workDir, 'package-set-construction')
const templateDir = path.join(workDir, 'template')
const buildDir = path.join(workDir, 'build')
const homeDir = path.join(workDir, 'home')

export const setup = async () => {
  if (!gitRev) {
    throw new Error(`Not enough arguments`)
  }

  if (await existsAsync(path.join(getTemplatesDir(), templateId))) {
    throw new Error(`Template ${templateId} already exists`)
  }

  await fs.chmod(workDir, 0o0711)
  await fs.mkdir(repoDir, { recursive: true })
  await fs.chown(repoDir, USER_UID, USER_GID)
  await fs.mkdir(homeDir, { recursive: true })
  await fs.chown(homeDir, USER_UID, USER_GID)
}

export const onExit = async () => {
  await fs.rm(workDir, { recursive: true, force: true })
}

let toolchain: string
let manifest: z.infer<typeof zLakeManifest>
let manifestHash: string
let isReusingPackageSet: boolean
let packagesLowerDir: string
export const steps: SCRIPT_STEPS = [
  {
    title: 'Checking out project',
    go() {
      const args = ['--bind', repoDir, '/work']
      sandbox(['git', 'clone', '--', gitUrl, '.'], { args })
      sandbox(['git', 'checkout', gitRev], { args })
      sandbox(['git', 'submodule', 'update', '--init', '--recursive'], { args })
    },
  },
  {
    title: 'Reading lean-toolchain and lake-manifest.json',
    async go() {
      try {
        if (!(await fs.lstat(path.join(repoDir, 'lean-toolchain'))).isFile()) {
          throw new Error('lean-toolchain is not a file')
        }
        toolchain = await fs
          .readFile(path.join(repoDir, 'lean-toolchain'), { encoding: 'utf-8' })
          .then(str => str.trim())
      } catch {
        throw new Error(`Could not read 'lean-toolchain' in the project's root`)
      }

      try {
        if (!(await fs.lstat(path.join(repoDir, 'lake-manifest.json'))).isFile()) {
          throw new Error('lake-manifest.json is not a file')
        }
      } catch {
        throw new Error(`Could not read 'lake-manifest.json' in the project's root`)
      }
      manifest = zLakeManifest.parse(
        JSON.parse(await fs.readFile(path.join(repoDir, 'lake-manifest.json'), { encoding: 'utf-8' })),
      )

      if (!STANDARD_TOOLCHAIN_ID_RE.test(toolchain)) {
        throw new Error(`The toolchain used by this project is not formatted like a standard Lean toolchain`)
      }
      const availableToolchains = exe('elan', ['toolchain', 'list'], { stdio: 'capture' }).split('\n')
      if (!availableToolchains.includes(toolchain)) {
        throw new Error(`The toolchain '${toolchain}' used by this project is not available`)
      }
    },
  },
  {
    title: 'Checking for preexisting package set',
    async go() {
      manifestHash = hashDependencies(toolchain, manifest)
      console.log(`lake-manifest.json's dependencies hash to ${manifestHash}`)
      if (await existsAsync(path.join(path.join(getPackageSetsDir(), manifestHash)))) {
        isReusingPackageSet = true
        packagesLowerDir = path.join(getPackageSetsDir(), manifestHash, 'data')
        console.log('Reusing existing package set')
      } else {
        isReusingPackageSet = false
        packagesLowerDir = path.join(packageSetDir, 'data')
        console.log('This package set needs to be created')
        await fs.mkdir(packagesLowerDir, { recursive: true })
        await fs.chown(packagesLowerDir, USER_UID, USER_GID)
        await fs.copyFile(path.join(repoDir, 'lean-toolchain'), path.join(packageSetDir, 'lean-toolchain'))
        await fs.copyFile(path.join(repoDir, 'lake-manifest.json'), path.join(packageSetDir, 'lake-manifest.json'))
        await fs.writeFile(path.join(packagesLowerDir, 'lakefile.toml'), generateLakefileForManifest(manifest))
      }
    },
  },
  {
    title: 'Downloading project dependencies',
    async go() {
      if (isReusingPackageSet) return

      const args =
        // prettier-ignore
        [
          '--bind', packagesLowerDir, '/work',
          '--bind', homeDir, '/home/build',
          '--ro-bind', path.join(packageSetDir, 'lean-toolchain'), '/work/lean-toolchain',
          '--ro-bind', path.join(packageSetDir, 'lake-manifest.json'), '/work/lake-manifest.json',
        ]

      sandbox(['mkdir', '-p', '.lake/packages'], { args })
      sandbox(['lake', 'resolve-deps'], { args })
      if (manifest.packages.some(pack => pack.name.toLowerCase() === 'mathlib')) {
        sandbox(['lake', 'exe', 'cache', 'get'], { args })
      }
      if (manifest.packages.some(pack => pack.name.toLowerCase() === 'tauceti')) {
        await fs.mkdir(path.join(homeDir, '.lake'))
        await fs.writeFile(
          path.join(homeDir, '.lake', 'config.toml'),
          toml.stringify({
            cache: {
              service: [
                {
                  name: 'tauceti',
                  kind: 's3',
                  artifactEndpoint: 'https://cache.taucetiproject.org/artifacts',
                  revisionEndpoint: 'https://cache.taucetiproject.org/revisions',
                },
              ],
            },
          }),
        )

        sandbox(
          ['lake', 'cache', 'get', '--service', 'tauceti', '--repo', 'TauCetiProject/TauCeti', '--package', 'TauCeti'],
          { args },
        )
      }
    },
  },
  {
    title: 'Building package dependencies',
    async go() {
      if (isReusingPackageSet) return

      const args =
        // prettier-ignore
        [
          '--bind', packagesLowerDir, '/work',
          '--bind', homeDir, '/home/build',
          '--ro-bind', path.join(packageSetDir, 'lean-toolchain'), '/work/lean-toolchain',
          '--ro-bind', path.join(packageSetDir, 'lake-manifest.json'), '/work/lake-manifest.json',
        ]

      sandbox(['lake', 'build', ...manifest.packages.map(pack => '@' + pack.name)], { args })
      await Promise.all([
        fs.unlink(path.join(packagesLowerDir, 'lake-manifest.json')),
        fs.unlink(path.join(packagesLowerDir, 'lakefile.toml')),
        fs.unlink(path.join(packagesLowerDir, 'lean-toolchain')),
      ])

      // Ensure that package set contains only `.lake/packages/*`
      if (!(await fs.lstat(path.join(packagesLowerDir, '.lake'))).isDirectory())
        throw new Error(`.lake is not a directory`)
      if (!(await fs.lstat(path.join(packagesLowerDir, '.lake', 'packages'))).isDirectory())
        throw new Error(`.lake/packages is not aan directory`)
      if ((await fs.readdir(packagesLowerDir)).length !== 1)
        throw new Error('Dependency build left artifacts besides `.lake` in the root directory')
      if ((await fs.readdir(path.join(packagesLowerDir, '.lake'))).length !== 1)
        throw new Error('Dependency build left artifacts besides `packages` in `.lake`')
    },
  },
  {
    title: 'Building package on top of dependencies',
    async go() {
      // TODO: if we're not constructing a read-only template, the read-only .lake/packages mount can be an overlay
      // TODO: write to the repodir to capture build artifacts
      const args =
        // prettier-ignore
        [
          '--overlay-src', repoDir,
          '--tmp-overlay', '/work',
          '--dir', '/work/.lake',
          '--ro-bind', path.join(packagesLowerDir, '.lake', 'packages'), '/work/.lake/packages',
          '--ro-bind', path.join(packagesLowerDir, '..', 'lean-toolchain'), '/work/lean-toolchain',
          '--ro-bind', path.join(packagesLowerDir, '..', 'lake-manifest.json'), '/work/lake-manifest.json',
        ]

      sandbox(['lake', 'build'], { args })
    },
  },
  {
    title: 'Constructing template',
    async go() {
      await fs.mkdir(templateDir)
      exe('rsync', [
        '-a',
        '--exclude=.git',
        '--exclude=.github',
        '--exclude=.lake',
        '--exclude=/metadata.json',
        `${repoDir}/`,
        `${templateDir}/`,
      ])

      const metadata = await readJson(path.join(buildDir, 'metadata.json'), z.object({ name: z.string() }))
      if (!metadata.success) throw metadata.error
      await fs.writeFile(
        path.join(templateDir, 'metadata.json'),
        JSON.stringify({
          name: metadata.data.name,
          packageSet: manifestHash,
        }),
      )
    },
  },
  {
    title: 'Placing package set and template',
    async go() {
      // Technically possible for the first rename to succeed and second to fail;
      // the package set placement won't be rolled back if this happens.
      if (!isReusingPackageSet) await fs.rename(packageSetDir, path.join(getPackageSetsDir(), manifestHash))
      await fs.rename(templateDir, path.join(getTemplatesDir(), templateId))
    },
  },
]

export const report = async () => {
  console.log('')
  console.log('[create-template] Done.')
  console.log(`  Template:     ${path.join(getTemplatesDir(), templateId)}`)
}

const elanDir = getElanDir()
const stdio = await bwrapStdio()
function sandbox(cmd: string[], opts?: { args?: string[] }) {
  exe(
    'setpriv',
    // prettier-ignore
    [ ...SETPRIV_BWRAP_ARGS,
      ...bindReadOnly(elanDir),
      '--setenv', 'HOME', '/home/build',
      '--setenv', 'ELAN_HOME', elanDir,
      '--setenv', 'MATHLIB_NO_CACHE_ON_UPDATE', '1',
      '--setenv', 'PATH', `${elanDir}/bin:/usr/local/bin:/usr/bin:/bin`,
      '--setenv', 'LAKE_RESTORE_ARTIFACTS', '1',
      '--setenv', 'LAKE_CACHE_DIR', '/home/build/.cache/lake',
      // Prevent Git from waiting for user input on a bad url (redundant)
      '--setenv', 'GIT_TERMINAL_PROMPT', '0',
      '--setenv', 'GIT_SSH_COMMAND', 'ssh -o BatchMode=yes',
      ...(opts?.args ?? ['--dir', '/work']),
      '--chdir', '/work',
      '--', ...cmd
    ],
    { stdio },
  )
}
