import fs from 'node:fs/promises'
import path from 'node:path'

import { getProjectDir } from '@leanprover/workbench-shared/node'
import { forbidden } from 'next/navigation'

import { getDb } from '@/lib/server/db'
import { canAccessProject, projectAccessSelect } from '@/lib/server/util'
import { getValidatedCredentialCookies } from '@/lib/server/vscAuth'

/** Queried by Nginx to authorize a request at a `file-<projectId>.` origin.
 * Any 2xx makes Nginx serve the file named in the `X-Validated-File-Path` response header,
 * whereas other codes cause Nginx to reject the original request. */
export async function GET(req: Request) {
  const uri = req.headers.get('X-File-Access-Uri') ?? ''
  // Since directory requests are rewritten to <dir>/index.html,
  // we can expect no trailing slash.
  const match = uri.match(/^\/([^/](.*[^/])?)$/)
  const projectId = req.headers.get('X-Project-Id') ?? ''

  const db = getDb()
  const project = await db.project.findUnique({
    where: { id: projectId },
    select: { id: true, ...projectAccessSelect },
  })

  if (!project) forbidden() // Project was deleted or bogus

  if (!match) forbidden()
  const rootDir = getProjectDir({ id: project.userId }, project.id)
  const realRootDir = await fs.realpath(rootDir).catch(() => null)
  if (!realRootDir) forbidden()
  const filePath = path.resolve(realRootDir, match[1]!)
  // Ensure the absolute path with symlinks resolved lives under `realRootDir`.
  // If resolution fails, we pass `filePath` through - Nginx will 404 it.
  const realFilePath = await fs.realpath(filePath).catch(() => filePath)
  if (realFilePath !== realRootDir && !realFilePath.startsWith(realRootDir + path.sep)) forbidden()

  const editorCredentials = await getValidatedCredentialCookies(req.headers.get('Cookie') ?? '')
  if (!editorCredentials.some(({ userId }) => canAccessProject({ id: userId }, project))) forbidden() // No access to project
  return new Response(null, { status: 200, headers: { 'X-Validated-File-Path': realFilePath } })
}
