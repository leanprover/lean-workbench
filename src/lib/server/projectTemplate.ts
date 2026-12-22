import fs from 'node:fs/promises'
import path from 'node:path'

import { leanVersionCompare, STANDARD_TOOLCHAIN_ID_RE, zTemplateId } from '@leanprover/workbench-shared'
import { getScriptsDir, getTemplatesDir } from '@leanprover/workbench-shared/node'
import z from 'zod'

import { githubAPI } from './github'
import { startTrackedCommand } from './trackedCommand'

export const zTemplateMetadata = z.object({
  name: z.string(),
  description: z.string().optional(),
  packageSet: z.string().optional(),
  readOnlyDeps: z.boolean().default(false),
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

/**
 * Get the (always non-empty) list of templates that can be created
 * from a fully qualified toolchain (e.g. `leanprover/lean4:v4.32.0`).
 */
export async function getAvailableTemplateSchemas(toolchain: string): Promise<string[]> {
  const match = toolchain.match(STANDARD_TOOLCHAIN_ID_RE)
  if (!match) return ['basic'] as const
  const [_lean, type, tag] = match

  if (type !== 'lean4') return ['basic'] as const

  const [isMathlibTag, isCSLibTag, isVersoTag] = await Promise.all([
    githubAPI(`/repos/leanprover-community/mathlib4/git/ref/tags/${tag}`).then(res => res.ok),
    githubAPI(`/repos/leanprover/cslib/git/ref/tags/${tag}`).then(res => res.ok),
    githubAPI(`/repos/leanprover/verso/git/ref/tags/${tag}`).then(
      res => res.ok && leanVersionCompare(tag!, 'v4.34.0') >= 0,
    ),
  ])

  return [
    ['basic'] as const,
    isMathlibTag ? (['mathlib'] as const) : [],
    isCSLibTag ? (['cslib'] as const) : [],
    isVersoTag ? (['verso-manual'] as const) : [],
  ].flat()
}

export const zTemplateCreation = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('schema'),
    toolchain: z.string().regex(STANDARD_TOOLCHAIN_ID_RE),
    schema: z.string(),
    readOnlyDepsSchema: z.boolean().default(false),
  }),
  z.object({
    type: z.literal('gitRepo'),
    gitRepo: z.string('Git repository is required').trim().min(1, 'Git repository is required'),
    gitRef: z.string('Git branch, tag, or commit required').trim().min(1, 'Git branch, tag, or commit required'),
    templateId: zTemplateId,
    templateName: z.string('Template name required').trim().min(1, 'Template name required'),
    readOnlyDepsGit: z.boolean().default(false),
  }),
])
type TemplateCreation = z.infer<typeof zTemplateCreation>

/**
 * Given a user's form responses,
 * spawn a tracked command for creating a package set and template (key 'create-template')
 */
export async function startTemplateCreation(props: TemplateCreation) {
  let args: string[]
  switch (props.type) {
    case 'schema': {
      const readOnly = props.readOnlyDepsSchema ? 'ro' : 'rw'
      const [_all, namespace, tag] = props.toolchain.match(STANDARD_TOOLCHAIN_ID_RE)!
      if (!/^[a-z-]*$/.test(props.schema)) throw new Error(`unexpected schema ${props.schema}`)
      args = ['create-template', 'from-builtin', readOnly, props.schema, namespace!, tag!]
      break
    }
    case 'gitRepo': {
      const readOnly = props.readOnlyDepsGit ? 'ro' : 'rw'
      args = [
        'create-template',
        'from-git',
        readOnly,
        props.templateId,
        props.templateName,
        props.gitRepo,
        props.gitRef,
      ]
    }
  }

  const scriptPath = path.join(getScriptsDir(), 'run-ts.mjs')
  return startTrackedCommand('create-template', { kind: 'admin' }, scriptPath, args)
}
