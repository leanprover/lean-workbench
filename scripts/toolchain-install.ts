/*
usage: run-ts.mjs toolchain-install <TOOLCHAIN>

example:
run-ts.mjs toolchain-install v4.37.1
*/

import path from 'node:path'

import { toolchainHasIleanMmap } from '@leanprover/workbench-shared'
import { exe, getElanDir, getScriptsDir, type SCRIPT_STEPS } from '@leanprover/workbench-shared/node'

const toolchain = process.argv[3]!

const elan = path.join(getElanDir(), 'bin', 'elan')

export const steps: SCRIPT_STEPS = [
  {
    title: 'Installing toolchain',
    async go() {
      exe(elan, ['toolchain', 'install', toolchain])
    },
  },
  ...(!toolchainHasIleanMmap(toolchain)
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
