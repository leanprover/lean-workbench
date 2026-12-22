import fs from 'node:fs/promises'
import path from 'node:path'

import { STANDARD_TOOLCHAIN_ID_RE, zTemplateId } from '@leanprover/workbench-shared'
import { getScriptsDir, getTemplatesDir } from '@leanprover/workbench-shared/node'
import z from 'zod'

import { githubAPI } from './github'
import { startTrackedCommand } from './trackedCommand'

export const zTemplateMetadata = z.object({
  name: z.string(),
  description: z.string().optional(),
  packageSet: z.string().optional(),
  hidden: z.boolean().optional(),
})

export type TemplateMetadata = z.infer<typeof zTemplateMetadata>

/**
 * Read metadata for a specified template,
 * raising an exception if the file is missing or un-parseable.
 */
export async function readTemplateMetadata(templateId: string): Promise<TemplateMetadata> {
  const metaPath = path.join(getTemplatesDir(), templateId, 'metadata.json')
  const raw = await fs.readFile(metaPath, 'utf-8')
  return zTemplateMetadata.parse(JSON.parse(raw))
}

/**
 * Store metadata for a specified template.
 */
export async function saveTemplateMetadata(templateId: string, config: TemplateMetadata) {
  const metaPath = path.join(getTemplatesDir(), templateId, 'metadata.json')
  await fs.writeFile(metaPath, JSON.stringify(/* Defensive re-validation */ zTemplateMetadata.parse(config)))
}

export interface TemplateInfo {
  id: string
  name: string
  description: string
  visible: boolean
}

export async function listTemplates(): Promise<TemplateInfo[]> {
  const templatesDir = getTemplatesDir()

  const result: TemplateInfo[] = []
  const entries = await fs.readdir(templatesDir, { withFileTypes: true })

  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    let meta: TemplateMetadata
    try {
      meta = await readTemplateMetadata(entry.name)
    } catch (err) {
      console.error(`Skipping template '${entry.name}' due to metadata error`, err)
      continue
    }
    result.push({
      id: entry.name,
      name: meta.name,
      description: meta.description ?? '',
      visible: !meta.hidden,
    })
  }

  return result
}

// --- Template Schemas ---

/**
 * Get the (always non-empty) list of templates that can be created
 * from a fully qualified toolchain (e.g. `leanprover/lean4:v4.32.0`).
 */
export async function getAvailableTemplateSchemas(toolchain: string): Promise<string[]> {
  const match = toolchain.match(STANDARD_TOOLCHAIN_ID_RE)
  if (!match) return ['basic']
  const [_lean, type, tag] = match

  if (type !== 'lean4') return ['basic']

  const [isMathlibTag, isCSLibTag] = await Promise.all([
    githubAPI(`/repos/leanprover-community/mathlib4/git/ref/tags/${tag}`).then(res => res.ok),
    githubAPI(`/repos/leanprover/cslib/git/ref/tags/${tag}`).then(res => res.ok),
  ])

  return [['basic'], isMathlibTag ? ['mathlib'] : [], isCSLibTag ? ['cslib'] : []].flat()
}

export const zTemplateCreation = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('schema'),
    toolchain: z.string().regex(STANDARD_TOOLCHAIN_ID_RE),
    schema: z.enum(['basic', 'mathlib', 'cslib']),
  }),
  z.object({
    type: z.literal('gitRepo'),
    gitRepo: z.string('Git repository is required').trim().min(1, 'Git repository is required'),
    gitRef: z.string('Git branch, tag, or commit required').trim().min(1, 'Git branch, tag, or commit required'),
    templateId: zTemplateId,
    templateName: z.string('Template name required').trim().min(1, 'Template name required'),
  }),
])
type TemplateCreation = z.infer<typeof zTemplateCreation>

/**
 * Given a toolchain of the form `<namespace>:<tag>`,
 * where `<tag>` exists as a Mathlib version,
 * spawn a tracked command for a basic Mathlib template (key 'create-template')
 */
export async function startTemplateCreation(props: TemplateCreation) {
  let args: string[]
  switch (props.type) {
    case 'schema': {
      const [_all, namespace, tag] = props.toolchain.match(STANDARD_TOOLCHAIN_ID_RE)!
      if (!/^[a-z-]*$/.test(props.schema)) throw new Error(`unexpected schema ${props.schema}`)
      args = ['create-template', 'from-builtin', props.schema, namespace!, tag!]
      break
    }
    case 'gitRepo': {
      args = ['create-template', 'from-git', props.templateId, props.templateName, props.gitRepo, props.gitRef]
      break
    }
  }

  const scriptPath = path.join(getScriptsDir(), 'run-ts.mjs')
  return startTrackedCommand('create-template', { kind: 'admin' }, scriptPath, args)
}
