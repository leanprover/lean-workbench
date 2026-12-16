import type { BuiltinProps, BuiltinTemplate } from './util.ts'

export default function template(props: BuiltinProps): BuiltinTemplate {
  return {
    name: `Lean ${props.versionTag} + Cslib`,
    description: 'Pre-built Cslib dependency',
    lakefile: {
      name: 'cslib-project',
      version: '0.1.1',
      defaultTargets: ['Main'],
      require: [
        {
          name: 'cslib',
          git: 'https://github.com/leanprover/cslib',
          rev: props.versionTag,
        },
      ],
      lean_lib: [{ name: 'Main' }],
    },
    templateFiles: [
      {
        filename: 'Main.lean',
        contents: `
module

import Cslib

#check Nat.add_comm`,
      },
    ],
  }
}
