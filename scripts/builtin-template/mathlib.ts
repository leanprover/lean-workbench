import type { BuiltinProps, BuiltinTemplate } from './util.ts'

export default function template(props: BuiltinProps): BuiltinTemplate {
  return {
    name: `Lean ${props.versionTag} + Mathlib`,
    description: 'Pre-built Mathlib dependency',
    lakefile: {
      name: `mathlib-project`,
      version: '0.0.1',
      defaultTargets: ['Main'],
      require: [
        {
          name: 'mathlib',
          git: 'https://github.com/leanprover-community/mathlib4.git',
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

import Mathlib

#check Nat.add_comm`,
      },
    ],
  }
}
