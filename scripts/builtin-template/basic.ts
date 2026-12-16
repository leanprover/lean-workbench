import type { BuiltinProps, BuiltinTemplate } from './util.ts'

export default function template(props: BuiltinProps): BuiltinTemplate {
  return {
    name: `Lean ${props.versionTag}`,
    description: `Minimal Lean project`,
    lakefile: {
      name: 'basic-project',
      version: '0.1.1',
      defaultTargets: ['Main'],
      lean_lib: [{ name: 'Main' }],
    },
    templateFiles: [
      {
        filename: 'Main.lean',
        contents: `
module

#check Nat.add_comm

#eval show IO Unit from
  IO.println "Hello, world!"`,
      },
    ],
  }
}
