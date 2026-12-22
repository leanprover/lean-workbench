/*
usage:
run-ts.mjs create-template from-git TEMPLATE_ID TEMPLATE_NAME GIT_URL GIT_REV
run-ts.mjs create-template from-builtin SCHEMA_NAME NAMESPACE VERSION_TAG

examples:
run-ts.mjs create-template from-git new-template "Template" https://github.com/gancherj/Lait-Starter.git main
run-ts.mjs create-template from-builtin basic lean4-nightly nightly-2026-04-04
run-ts.mjs create-template from-builtin mathlib lean4 v4.37.0
*/

import fs from 'node:fs/promises'
import path from 'node:path'

import { STANDARD_TOOLCHAIN_ID_RE } from '@leanprover/workbench-shared'
import {
  assertRealDir,
  assertRealFile,
  bindReadOnly,
  bwrapStdio,
  exe,
  existsAsync,
  generateLakefileForManifest,
  getElanDir,
  getPackageSetsDir,
  getTemplatesDir,
  hashDependencies,
  makeTempBuildDir,
  mkUserDir,
  type SCRIPT_STEPS,
  SETPRIV_BWRAP_ARGS,
  USER_GID,
  USER_UID,
  zLakeManifest,
} from '@leanprover/workbench-shared/node'
import * as toml from 'smol-toml'
import type z from 'zod'

import { type BuiltinProps, type BuiltinTemplate, writeTemplateFile } from './builtin-template/util.ts'

const source = process.argv[3]!

/*
## Obtaining source code

The first steps are to obtain the source code in the `$WORK/source/` directory,
either by git checkout or by placing a schematic template.

The end result needs to be a `$WORK/source/` directory that contains:

 - `lean-toolchain`
 - `lakefile.{toml,lean}`
 - `lake-manifest.json`

Schematic template creation is slightly wasteful: we have to check out all the dependencies in order to create a lake-manifest.json,
and then we throw that checkout away to build a package set cleanly.
*/
let templateId: string
let templateName: string
let templateDescription: string | null
let sourceSteps: SCRIPT_STEPS
if (source === 'from-git') {
  const [id, name, gitUrl, gitRev] = process.argv.slice(4) as [string, string, string, string]
  templateId = id
  templateName = name
  templateDescription = null

  sourceSteps = [
    {
      title: 'Checking out project',
      go() {
        const args = ['--bind', sourceDir, '/work']
        sandbox(['git', 'clone', '--', gitUrl, '.'], { args })
        sandbox(['git', 'checkout', gitRev], { args })
        sandbox(['git', 'submodule', 'update', '--init', '--recursive'], { args })
      },
    },
  ]
} else if (source === 'from-builtin') {
  const [templateSchema, namespace, versionTag] = process.argv.slice(4) as [string, string, string]
  const generator = (await import(`./builtin-template/${templateSchema}.ts`)) as {
    default: (input: BuiltinProps) => BuiltinTemplate
  }
  const template = generator.default({ namespace, versionTag })
  templateId = `${templateSchema}-${versionTag.replaceAll('.', '-')}`
  templateName = template.name
  templateDescription = template.description
  const toolchain = `leanprover/${namespace}:${versionTag}`

  sourceSteps = [
    {
      title: 'Generating template',
      async go() {
        await fs.chown(sourceDir, USER_UID, USER_GID)
        await fs.writeFile(path.join(sourceDir, 'lean-toolchain'), toolchain)
        await fs.writeFile(path.join(sourceDir, 'lakefile.toml'), toml.stringify(template.lakefile))
        for (const entry of template.templateFiles) {
          await writeTemplateFile(sourceDir, entry)
        }
      },
    },
    {
      title: 'Generating lake-manifest.json',
      async go() {
        sandbox(['lake', '--keep-toolchain', 'resolve-deps'], { args: ['--bind', sourceDir, '/work'] })
        sandbox(['rm', '-rf', '.lake'], { args: ['--bind', sourceDir, '/work'] })
      },
    },
  ]
} else {
  throw new Error(`Unknown creation recipe ${source}`)
}

/*
## Setup and teardown

We create `workDir` in the setup step rather than as a top-level await
in order to ensure that `run-ts.mjs` won't create a directory
until after entering the try-finally block that will clean it up.
*/
let workDir: string
let sourceDir: string
let packageSetBuildDir: string
let templateDir: string
let homeDir: string
export const setup = async () => {
  workDir = await makeTempBuildDir('create')
  sourceDir = path.join(workDir, 'source')
  packageSetBuildDir = path.join(workDir, 'package-set-build')
  templateDir = path.join(workDir, 'template')
  homeDir = path.join(workDir, 'home')

  if (await existsAsync(path.join(getTemplatesDir(), templateId))) {
    throw new Error(`Template ${templateId} already exists`)
  }

  await fs.chmod(workDir, 0o0711)
  await mkUserDir(sourceDir)
  await mkUserDir(homeDir)
}

export const onExit = async () => {
  exe('rm', ['-rf', '--', workDir])
}

/*
## Package set and template creation creation steps
*/
let toolchain: string
let manifest: z.infer<typeof zLakeManifest>
let manifestHash: string
let isReusingPackageSet: boolean
export const steps: SCRIPT_STEPS = [
  ...sourceSteps,
  {
    title: 'Reading lean-toolchain and lake-manifest.json',
    async go() {
      await assertRealFile(path.join(sourceDir, 'lean-toolchain'), 'source directory missing lean-toolchain')
      toolchain = await fs
        .readFile(path.join(sourceDir, 'lean-toolchain'), { encoding: 'utf-8' })
        .then(str => str.trim())

      await assertRealFile(path.join(sourceDir, 'lake-manifest.json'), 'source directory missing lake-manifest.json')
      manifest = zLakeManifest.parse(
        JSON.parse(await fs.readFile(path.join(sourceDir, 'lake-manifest.json'), { encoding: 'utf-8' })),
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
        console.log('Reusing existing package set')
      } else {
        isReusingPackageSet = false
        console.log('This package set needs to be created')
        await mkUserDir(packageSetBuildDir)
        await mkUserDir(path.join(packageSetBuildDir, 'data'))
        await mkUserDir(path.join(packageSetBuildDir, 'cache'))
        await fs.copyFile(
          path.join(sourceDir, 'lean-toolchain'),
          path.join(packageSetBuildDir, 'data', 'lean-toolchain'),
        )
        await fs.copyFile(
          path.join(sourceDir, 'lake-manifest.json'),
          path.join(packageSetBuildDir, 'data', 'lake-manifest.json'),
        )
        await fs.writeFile(
          path.join(packageSetBuildDir, 'data', 'lakefile.toml'),
          generateLakefileForManifest(manifest),
        )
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
          '--bind', packageSetBuildDir, '/work',
          '--bind', homeDir, '/home/build',
          '--setenv', 'LAKE_CACHE_DIR', '/work/cache',
          '--ro-bind', path.join(packageSetBuildDir, 'data', 'lean-toolchain'), '/work/data/lean-toolchain',
          '--ro-bind', path.join(packageSetBuildDir, 'data', 'lake-manifest.json'), '/work/data/lake-manifest.json',
        ]

      sandbox(['mkdir', '-p', 'data/.lake/packages'], { args })
      sandbox(['lake', 'resolve-deps'], { args, cwd: '/work/data' })
      if (manifest.packages.some(pack => pack.name.toLowerCase() === 'mathlib')) {
        sandbox(['lake', 'exe', 'cache', 'get'], { args, cwd: '/work/data' })
      }
    },
  },
  {
    title: 'Building dependencies',
    async go() {
      if (isReusingPackageSet) return

      const args =
        // prettier-ignore
        [
          '--bind', packageSetBuildDir, '/work',
          '--bind', homeDir, '/home/build',
          '--setenv', 'LAKE_CACHE_DIR', '/work/cache',
          '--ro-bind', path.join(packageSetBuildDir, 'data', 'lean-toolchain'), '/work/data/lean-toolchain',
          '--ro-bind', path.join(packageSetBuildDir,'data', 'lake-manifest.json'), '/work/data/lake-manifest.json',
        ]

      if (manifest.packages.length > 0) {
        console.log(`building default target(s) for ${manifest.packages.map(pack => pack.name).join(', ')}`)
        sandbox(['lake', 'build', ...manifest.packages.map(pack => '@' + pack.name)], { args, cwd: '/work/data' })
      }

      // Remove .lake/config lakefile construction cache, if it exists
      sandbox(['rm', '-rf', 'data/.lake/config'], { args })

      await Promise.all([
        fs.unlink(path.join(packageSetBuildDir, 'data', 'lake-manifest.json')),
        fs.unlink(path.join(packageSetBuildDir, 'data', 'lakefile.toml')),
        fs.unlink(path.join(packageSetBuildDir, 'data', 'lean-toolchain')),
      ])
    },
  },
  {
    title: 'Constructing package set',
    async go() {
      if (isReusingPackageSet) return
      const packageSetDir = path.join(workDir, 'package-set-construction')
      await mkUserDir(packageSetDir)
      await fs.copyFile(path.join(sourceDir, 'lean-toolchain'), path.join(packageSetDir, 'lean-toolchain'))
      await fs.copyFile(path.join(sourceDir, 'lake-manifest.json'), path.join(packageSetDir, 'lake-manifest.json'))
      await mkUserDir(path.join(packageSetDir, 'data'))
      await mkUserDir(path.join(packageSetDir, 'data', '.lake'))

      // Defensive: an adversary *could* retain write access to `packageSetBuildDir` in some circumstances
      // The copy operation creates a definitely-not-mutable directory
      sandbox(['cp', '-a', '--reflink=auto', '/src/data', '/src/cache', '/work/'], {
        args: // prettier-ignore
        [
          '--ro-bind', packageSetBuildDir, '/src',
          '--bind', packageSetDir, '/work',
        ],
      })

      await assertRealDir(path.join(packageSetDir, 'cache'))
      await assertRealDir(path.join(packageSetDir, 'data'))
      await assertRealDir(path.join(packageSetDir, 'data', '.lake'))
      await assertRealDir(path.join(packageSetDir, 'data', '.lake', 'packages'))
      if ((await fs.readdir(path.join(packageSetDir, 'data'))).length !== 1)
        throw new Error('Dependency build left artifacts besides `.lake` in the root directory')
      if ((await fs.readdir(path.join(packageSetDir, 'data', '.lake'))).length !== 1)
        throw new Error('Dependency build left artifacts besides `packages` in `.lake`')

      // Even if the template build fails, we cache the package set at this point
      await fs.rename(packageSetDir, path.join(getPackageSetsDir(), manifestHash))
    },
  },
  {
    title: 'Building package on top of dependencies',
    async go() {
      const packageSetDir = path.join(getPackageSetsDir(), manifestHash)

      // TODO: if we're not constructing a read-only template, the read-only .lake/packages mount can be an overlay
      // TODO: write to the repodir to capture build artifacts
      const args =
        // prettier-ignore
        [
          '--overlay-src', sourceDir,
          '--tmp-overlay', '/work',
          '--dir', '/work/.lake',
          '--ro-bind', path.join(sourceDir, 'lake-manifest.json'), '/work/lake-manifest.json',
          '--ro-bind', path.join(packageSetDir, 'data', '.lake', 'packages'), '/work/.lake/packages',
          '--ro-bind', path.join(packageSetDir, 'lean-toolchain'), '/work/lean-toolchain',
          '--overlay-src', path.join(packageSetDir, 'cache'),
          '--tmp-overlay', '/cache',
          '--setenv', 'LAKE_CACHE_DIR', '/cache',
          '--setenv', 'LAKE_ARTIFACT_CACHE', 'false',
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
        `${sourceDir}/`,
        `${templateDir}/`,
      ])

      await fs.writeFile(
        path.join(templateDir, 'metadata.json'),
        JSON.stringify({
          name: templateName,
          packageSet: manifestHash,
          ...(templateDescription ? { description: templateDescription } : {}),
        }),
      )
    },
  },
  {
    title: 'Placing package set and template',
    async go() {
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
function sandbox(cmd: string[], opts?: { args?: string[]; cwd?: string }) {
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
      '--chdir', opts?.cwd ?? '/work',
      '--', ...cmd
    ],
    { stdio },
  )
}
