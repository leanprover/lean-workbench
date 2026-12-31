/*
usage:
run-ts.mjs create-template from-git READONLY? TEMPLATE_ID TEMPLATE_NAME GIT_URL GIT_REV
run-ts.mjs create-template from-builtin READONLY? SCHEMA_NAME NAMESPACE VERSION_TAG

examples:
run-ts.mjs create-template from-git ro new-template "Template" https://github.com/gancherj/Lait-Starter.git main
run-ts.mjs create-template from-builtin rw basic lean4-nightly nightly-2026-04-04
run-ts.mjs create-template from-builtin ro mathlib lean4 v4.37.0
*/

import fs from 'node:fs/promises'
import path from 'node:path'

import { STANDARD_TOOLCHAIN_ID_RE, toolchainHasIleanMmap } from '@leanprover/workbench-shared'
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
  getScriptsDir,
  getTemplatesDir,
  hashDependencies,
  type LakeManifest,
  makeTempBuildDir,
  mkUserDir,
  type SCRIPT_STEPS,
  SETPRIV_BWRAP_ARGS,
  USER_GID,
  USER_UID,
  zLakeManifest,
} from '@leanprover/workbench-shared/node'
import * as toml from 'smol-toml'

import { type TemplateData, type TemplateProps, writeTemplateFile } from './template-schema/schema.ts'
const source = process.argv[3]!
const readOnlyDeps = process.argv[4] === 'ro'

/*
## Setup and teardown

We create `workDir` in the setup step rather than as a top-level await
in order to ensure that `run-ts.mjs` won't create a directory
until after entering the try-finally block that will clean it up.
*/
let workDir: string
let sourceDir: string
let homeDir: string
let templateDestDir: string
export const setup = async () => {
  workDir = await makeTempBuildDir('create')
  sourceDir = path.join(workDir, 'source')
  homeDir = path.join(workDir, 'home')
  templateDestDir = path.join(getTemplatesDir(), templateId)

  if (await existsAsync(templateDestDir)) {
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
## Obtaining source code

The first step of template creation is to get source code in the `$WORK/source/` directory,
either by git checkout or by placing a schematic template.

The end result needs to be a `$WORK/source/` directory that contains:

 - `lean-toolchain`
 - `lakefile.{toml,lean}`
 - `lake-manifest.json`

Note that schematic template creation is intentionally a bit wasteful.
We check out all the dependencies in order to create a lake-manifest.json, and then we throw that checkout away to build a package set cleanly.
*/
let templateId: string
let templateName: string
let templateDescription: string | null
let sourceSteps: SCRIPT_STEPS
if (source === 'from-git') {
  const [id, name, gitUrl, gitRev] = process.argv.slice(5) as [string, string, string, string]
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
  const [templateSchema, namespace, versionTag] = process.argv.slice(5) as [string, string, string]
  const generator = (await import(`./template-schema/${templateSchema}.ts`)) as {
    default: (input: TemplateProps) => TemplateData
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
## Locate or create package set
*/
let toolchain: string
let manifest: LakeManifest
let manifestHash: string
let packageSetSandboxDir: string
let packageSetConstructionDir: string
let isReusingPackageSet: boolean
const packageSetSteps: SCRIPT_STEPS = [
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
        packageSetSandboxDir = path.join(workDir, 'package-set-build')
        await mkUserDir(packageSetSandboxDir)
        await fs.copyFile(path.join(sourceDir, 'lean-toolchain'), path.join(packageSetSandboxDir, 'lean-toolchain'))
        await fs.copyFile(
          path.join(sourceDir, 'lake-manifest.json'),
          path.join(packageSetSandboxDir, 'lake-manifest.json'),
        )
        await fs.writeFile(path.join(packageSetSandboxDir, 'lakefile.toml'), generateLakefileForManifest(manifest))
      }
    },
  },
  {
    title: 'Downloading package dependencies',
    async go() {
      if (isReusingPackageSet) return

      const args =
        // prettier-ignore
        [
          '--bind', packageSetSandboxDir, '/work',
          '--bind', homeDir, '/home/build',
          '--setenv', 'LAKE_CACHE_DIR', '/work/.cache',
          '--ro-bind', path.join(packageSetSandboxDir, 'lean-toolchain'), '/work/lean-toolchain',
          '--ro-bind', path.join(packageSetSandboxDir, 'lake-manifest.json'), '/work/lake-manifest.json',
        ]

      sandbox(['mkdir', '-p', '.lake/packages'], { args })
      sandbox(['lake', '--keep-toolchain', 'resolve-deps'], { args })
      if (manifest.packages.some(pack => pack.name.toLowerCase() === 'mathlib')) {
        sandbox(['lake', 'exe', 'cache', 'get'], { args })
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
          '--bind', packageSetSandboxDir, '/work',
          '--bind', homeDir, '/home/build',
          '--setenv', 'LAKE_CACHE_DIR', '/work/.cache',
          '--ro-bind', path.join(packageSetSandboxDir, 'lean-toolchain'), '/work/lean-toolchain',
          '--ro-bind', path.join(packageSetSandboxDir, 'lake-manifest.json'), '/work/lake-manifest.json',
        ]

      if (manifest.packages.length > 0) {
        console.log(`building default target(s) for ${manifest.packages.map(pack => pack.name).join(', ')}`)
        const targets = manifest.packages
          .map(({ name }) => `@${name}`)
          // up through v4.38.0-rc2, Verso's default targets don't build if verso is a dependent package
          // should be removed after v4.38.0 is released
          .flatMap(name => {
            if (name === '@verso') {
              return [
                '@verso/Verso',
                '@verso/verso',
                '@verso/VersoManual',
                '@verso/VersoBlog',
                '@verso/VersoIlluminate',
                '@verso/VersoTutorial',
                '@verso/«verso-serve»',
                '@verso/«verso-literate»',
                '@verso/«verso-html»',
                '@verso/«verso-literate-html»',
                '@verso/«verso-literate-plan»',
                '@verso/Errata',
              ]
            }
            return [name]
          })
        sandbox(['lake', 'build', ...targets], { args })
      }

      // Remove .lake/config lakefile construction cache, if it exists
      sandbox(['rm', '-rf', '.lake/config'], { args })
    },
  },
  {
    title: 'Create .ilean.mmap files',
    async go() {
      if (isReusingPackageSet) return

      const [_all, _namespace, tag] = toolchain.match(STANDARD_TOOLCHAIN_ID_RE)!
      if (!toolchainHasIleanMmap(tag!)) return

      const args =
        // prettier-ignore
        [
          '--bind', packageSetSandboxDir, '/work',
          '--ro-bind', getScriptsDir(), '/scripts'
        ]

      sandbox(['elan', 'run', toolchain, 'lean', '--run', '/scripts/write-ilean-mmap.lean', '/work/.lake/packages'], {
        args,
      })
    },
  },
  {
    title: 'Constructing package set',
    async go() {
      if (isReusingPackageSet) return

      await Promise.all([
        fs.unlink(path.join(packageSetSandboxDir, 'lake-manifest.json')),
        fs.unlink(path.join(packageSetSandboxDir, 'lakefile.toml')),
        fs.unlink(path.join(packageSetSandboxDir, 'lean-toolchain')),
      ])

      packageSetConstructionDir = path.join(workDir, 'package-set-construction')
      await fs.mkdir(packageSetConstructionDir)
      await mkUserDir(path.join(packageSetConstructionDir, 'project'))
      await fs.copyFile(path.join(sourceDir, 'lean-toolchain'), path.join(packageSetConstructionDir, 'lean-toolchain'))
      await fs.copyFile(
        path.join(sourceDir, 'lake-manifest.json'),
        path.join(packageSetConstructionDir, 'lake-manifest.json'),
      )

      // Defensive: an adversary *could* retain write access to `packageSetSandboxDir` in some circumstances
      // The copy operation creates a definitely-not-mutable directory
      sandbox(['cp', '-aT', '--reflink=auto', '/src', '/work'], {
        args: // prettier-ignore
        [
          '--ro-bind', packageSetSandboxDir, '/src',
          '--bind', path.join(packageSetConstructionDir, 'project'), '/work',
        ],
      })

      await assertRealDir(path.join(packageSetConstructionDir, 'project'))
      await assertRealDir(path.join(packageSetConstructionDir, 'project', '.lake'))
      await assertRealDir(path.join(packageSetConstructionDir, 'project', '.lake', 'packages'))
      if (await existsAsync(path.join(packageSetConstructionDir, 'project', '.cache'))) {
        await assertRealDir(path.join(packageSetConstructionDir, 'project', '.cache'))
        if ((await fs.readdir(path.join(packageSetConstructionDir, 'project'))).length !== 2)
          throw new Error('Dependency build left artifacts besides `.lake` and `.cache` in the root directory')
      } else {
        if ((await fs.readdir(path.join(packageSetConstructionDir, 'project'))).length !== 1)
          throw new Error('Dependency build left artifacts besides `.lake` in the root directory')
      }
      if ((await fs.readdir(path.join(packageSetConstructionDir, 'project', '.lake'))).length !== 1)
        throw new Error('Dependency build left artifacts besides `packages` in `.lake`')
    },
  },
  {
    title: 'Regenerating .git indices for package set',
    async go() {
      if (isReusingPackageSet) return

      // a one-second delay should make sure that we won't run into Racy Git problems
      // https://www.kernel.org/pub/software/scm/git/docs/technical/racy-git.html
      await new Promise(resolve => setTimeout(resolve, 1_000))

      const packagesDir = path.join(packageSetConstructionDir, 'project', '.lake', 'packages')
      for (const packageName of await fs.readdir(packagesDir)) {
        const packageDir = path.join(packagesDir, packageName)
        const dirStat = await fs.lstat(packageDir).catch(() => undefined)
        if (!dirStat?.isDirectory()) continue
        const gitStat = await fs.lstat(path.join(packageDir, '.git')).catch(() => undefined)
        if (!gitStat?.isDirectory()) continue

        console.log(`Regenerating .git index for ${packageName}`)
        const args = ['--unshare-net', '--bind', packageDir, '/work']
        try {
          sandbox(['git', '-c', 'core.fsmonitor=false', 'update-index', '-q', '--refresh'], { args })
        } catch {
          console.error(
            `\x1b[1;31mWarning: failed to regenerate git index for ${packageName}\x1b[0m\nProject startup performance may be significantly degraded.`,
          )
        }
      }

      // Even if the template build fails, we cache the package set at this point
      await fs.rename(packageSetConstructionDir, path.join(getPackageSetsDir(), manifestHash))
    },
  },
]

/*
## Validate and create template
*/
export const steps: SCRIPT_STEPS = [
  ...sourceSteps,
  ...packageSetSteps,
  {
    title: 'Building package on top of read-only package set',
    async go() {
      const packageSetDir = path.join(getPackageSetsDir(), manifestHash)

      // TODO: capture build artifacts from this step in the template (https://github.com/leanprover/lean-workbench/issues/50)
      const args =
        // prettier-ignore
        [
          '--overlay-src', path.join(packageSetDir, 'project'),
          '--overlay-src', sourceDir,
          '--tmp-overlay', '/work',
          '--setenv', 'LAKE_CACHE_DIR', '/work/.cache',
          '--ro-bind', path.join(sourceDir, 'lake-manifest.json'), '/work/lake-manifest.json',
          '--ro-bind', path.join(packageSetDir, 'lean-toolchain'), '/work/lean-toolchain',
          ...(readOnlyDeps ? ['--ro-bind', path.join(packageSetDir, 'project', '.lake', 'packages'), '/work/.lake/packages'] : []),
        ]

      sandbox(['lake', 'build'], { args })
    },
  },
  {
    title: 'Constructing template',
    async go() {
      const templateDir = path.join(workDir, 'template-construction')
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
          readOnlyDeps: readOnlyDeps,
          ...(templateDescription ? { description: templateDescription } : {}),
        }),
      )

      await fs.rename(templateDir, templateDestDir)
    },
  },
]

/*
## Sandboxing utility

TODO: make this a library
*/
const elanDir = getElanDir()
const stdio = await bwrapStdio()
function sandbox(cmd: string[], opts: { args: string[] }) {
  exe(
    'setpriv',
    // prettier-ignore
    [ ...SETPRIV_BWRAP_ARGS,
      ...bindReadOnly(elanDir),
      '--setenv', 'HOME', '/home/build',
      '--setenv', 'ELAN_HOME', elanDir,
      '--setenv', 'MATHLIB_NO_CACHE_ON_UPDATE', '1',
      '--setenv', 'PATH', `${elanDir}/bin:/usr/local/bin:/usr/bin:/bin`,
      // Only use Lake cache with explicit opt-in
      '--setenv', 'LAKE_ARTIFACT_CACHE', 'false',
      '--setenv', 'LAKE_RESTORE_ARTIFACTS', '1',
      // Prevent Git from waiting for user input on a bad url (redundant)
      '--setenv', 'GIT_TERMINAL_PROMPT', '0',
      '--setenv', 'GIT_SSH_COMMAND', 'ssh -o BatchMode=yes',
      ...opts.args,
      '--chdir', '/work',
      '--', ...cmd
    ],
    { stdio },
  )
}
