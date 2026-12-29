import { createHash } from 'node:crypto'

import * as toml from 'smol-toml'
import { z } from 'zod'

/** When parsing a lake manifest, we're only dealing with a restricted set of package names that avoid strange filesystem behavior:
Alphanumeric identifiers plus periods, hyphens, and underscores, excluding `.` and `..`, optionally surrounded by french quotes. */
export const SAFE_LEAN_FILENAME_IN_MANIFEST = /^(((?!\.\.?$)[A-Za-z0-9._-]+)|(«(?!\.\.?»$)[A-Za-z0-9._-]+)»)$/

/** Structure of lake manifest files that the Workbench is expected to be able to. */
export const zLakeManifest = z.object({
  version: z.string().regex(/^1\.\d+\.\d+$/),
  lakeDir: z.literal('.lake').optional(),
  packagesDir: z.literal('.lake/packages').optional(),
  name: z.string(),
  packages: z.array(
    z.object({
      type: z.literal('git'),
      subDir: z.string().nullable(),
      scope: z.string().default(''),
      rev: z.string().regex(/^[0-9a-f]{40}$/),
      name: z
        .string()
        .regex(SAFE_LEAN_FILENAME_IN_MANIFEST, `a package's name is not safe as a potential file or directory name`),
      manifestFile: z.string(),
      inputRev: z.string().nullable(),
      url: z.url(),
      configFile: z.string(),
      inherited: z.boolean(),
    }),
  ),
})
export type LakeManifest = z.infer<typeof zLakeManifest>

/** Spec: If a toolchain and manifest hash to the same value,
then `lake resolve-deps` for that toolchain + manifest + generated-toml should produce identical results. */
export function hashDependencies(toolchain: string, manifest: z.infer<typeof zLakeManifest>) {
  const packages = manifest.packages.map<[string, unknown]>(obj => {
    // Inherited
    const { inherited: _inherited, inputRev: _inputRev, name, ...packageInfo } = obj
    return [name, Object.entries(packageInfo).toSorted(([a], [b]) => a.localeCompare(b))]
  })

  const canonical = { version: manifest.version, packages: packages }
  return createHash('sha256').update('v1').update(toolchain).update(JSON.stringify(canonical)).digest('hex')
}

/** Create a TOML lakefile that matches the structure of a lake manifest closely enough that Lake won't try to update it.
Both inherited and direct packages will be explicitly required. */
export function generateLakefileForManifest(manifest: z.infer<typeof zLakeManifest>) {
  return toml.stringify({
    name: '__manifest-build',
    // The reversed order appears to avoid some instances where lakefiles get rebuilt
    // That mostly matters pre-v4.31.0, where rebuilt lakefiles get written under the .lake/packages path
    require: manifest.packages
      .map(pack => ({ ...(pack.inputRev === null ? {} : { rev: pack.inputRev }), name: pack.name, git: pack.url }))
      .toReversed(),
  })
}
