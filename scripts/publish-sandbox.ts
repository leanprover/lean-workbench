// TODO: move the sandboxing logic from lib/server/publish.ts to here

import { spawnSync } from 'node:child_process'

import { bwrapStdio } from '@leanprover/workbench-shared/node'

const result = spawnSync('setpriv', process.argv.slice(2), { stdio: await bwrapStdio() })
if (result.error) console.error(`[publish-sandbox] ${result.error.message}`)
process.exit(result.status ?? 1)
