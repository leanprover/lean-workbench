import { builtinModules, stripTypeScriptTypes } from 'node:module'

import commonjs from '@rollup/plugin-commonjs'
import { nodeResolve } from '@rollup/plugin-node-resolve'

/** Bundles the tool into one self-contained file in the skill that tells agents how to use it. */
const config = {
  input: 'src/agent-collab.ts',
  output: { file: '../workbench-data/skills/workbench-collab/scripts/agent-collab.mjs', format: 'es' },
  external: id => id.startsWith('node:') || builtinModules.includes(id),
  plugins: [
    {
      // Our sources are erasable syntax only, so strip their types as Node does when running them directly.
      name: 'strip-types',
      transform: (code, id) => (id.endsWith('.ts') ? stripTypeScriptTypes(code) : null),
    },
    nodeResolve({ exportConditions: ['node'], dedupe: ['yjs'] }),
    // `ws` is CommonJS, and tries its optional native helpers only if they are installed.
    commonjs({ ignore: ['bufferutil', 'utf-8-validate'] }),
  ],
  // Dependencies' warnings (zod's circular imports and annotation comments) are not ours to act on.
  onwarn: (warning, warn) => {
    if (![warning.id, ...(warning.ids ?? [])].some(id => id?.includes('/node_modules/'))) warn(warning)
  },
}

export default config
