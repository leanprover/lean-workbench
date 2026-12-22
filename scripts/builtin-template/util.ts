import fs from 'node:fs/promises'
import path from 'node:path'

import { USER_GID, USER_UID } from '@leanprover/workbench-shared/node'
import * as toml from 'smol-toml'

/** A builtin template is a module that default-exports a function from BuiltinProps to {@link BuiltinTemplate}. */
export interface BuiltinProps {
  namespace: string
  versionTag: string
}

/** A builtin template is a module that default-exports a function from {@link BuiltinProps} to BuiltinTemplate. */
export interface BuiltinTemplate {
  name: string
  description: string
  lakefile: unknown
  templateFiles: TemplateFile[]
}

/** A TemplateFile is an entry in a BuiltinTemplate */
export interface TemplateFile {
  dir?: string[]
  filename: string
  /** String file contents, or an object that will be TOML-encoded */
  contents: unknown
}

/** Writes a {@link TemplateFile} */
export async function writeTemplateFile(root: string, { dir, filename, contents }: TemplateFile) {
  await fs.mkdir(path.join(root, ...(dir ?? [])), { recursive: true })

  const filePath = path.join(root, ...(dir ?? []), filename)
  console.log(`Writing ${filePath}`)
  const fileContents = typeof contents === 'string' ? contents : toml.stringify(contents)
  await fs.writeFile(filePath, fileContents)
  await fs.chown(filePath, USER_UID, USER_GID)
}
