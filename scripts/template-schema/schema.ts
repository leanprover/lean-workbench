import fs from 'node:fs/promises'
import path from 'node:path'

import { USER_GID, USER_UID } from '@leanprover/workbench-shared/node'
import * as toml from 'smol-toml'

/** A template schema is a module that default-exports a function from TemplateProps to {@link TemplateData}. */
export interface TemplateProps {
  namespace: string
  versionTag: string
}

/** A template schema is a module that default-exports a function from {@link TemplateProps} to TemplateData. */
export interface TemplateData {
  name: string
  description: string
  lakefile: unknown
  templateFiles: TemplateFile[]
}

/** A TemplateFile describes a file in {@link TemplateData} */
export interface TemplateFile {
  dir?: string[]
  filename: string
  /** String file contents, or an object that will be TOML-encoded */
  contents: unknown
}

/** Writes a {@link TemplateFile} to disk relative to a given root */
export async function writeTemplateFile(root: string, { dir, filename, contents }: TemplateFile) {
  await fs.mkdir(path.join(root, ...(dir ?? [])), { recursive: true })

  const filePath = path.join(root, ...(dir ?? []), filename)
  console.log(`Writing ${filePath}`)
  const fileContents = typeof contents === 'string' ? contents.trim() + '\n' : toml.stringify(contents)
  await fs.writeFile(filePath, fileContents)
  await fs.chown(filePath, USER_UID, USER_GID)
}
