/*
usage: run-ts.mjs toolchain-install <TOOLCHAIN>

example:
run-ts.mjs toolchain-install v4.37.1
*/

import path from 'node:path'

import {
  LEAN_BETA_VERSION_RE,
  LEAN_NIGHTLY_VERSION_RE,
  LEAN_STABLE_VERSION_RE,
  leanVersionCompare,
} from '@leanprover/workbench-shared'
import { exe, getElanDir, getScriptsDir, type SCRIPT_STEPS } from '@leanprover/workbench-shared/node'

const toolchain = process.argv[3]!

const elan = path.join(getElanDir(), 'bin', 'elan')

const shouldMakeIleanMmap =
  ((LEAN_STABLE_VERSION_RE.test(toolchain) || LEAN_BETA_VERSION_RE.test(toolchain)) &&
    leanVersionCompare(toolchain, 'v4.37.0') >= 0) ||
  (LEAN_NIGHTLY_VERSION_RE.test(toolchain) && toolchain >= 'nightly-2026-12-14')

export const steps: SCRIPT_STEPS = [
  {
    title: 'Installing toolchain',
    async go() {
      exe(elan, ['toolchain', 'install', toolchain])
    },
  },
  ...(!shouldMakeIleanMmap
    ? []
    : [
        {
          title: 'Creating toolchain .ilean.mmap files',
          async go() {
            const toolchainLibDir = exe(elan, ['run', toolchain, 'lean', '--print-libdir'], { stdio: 'capture' }).trim()
            try {
              exe(elan, [
                'run',
                toolchain,
                'lean',
                '--run',
                path.join(getScriptsDir(), 'write-ilean-mmap.lean'),
                toolchainLibDir,
              ])
            } catch (e) {
              console.error(`\x1b[1;31mWarning: failed to create .ilean.mmap files for toolchain ${toolchain}\x1b[0m`)
            }
          },
        },
      ]),
]
