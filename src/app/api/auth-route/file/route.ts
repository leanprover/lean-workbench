import fs from 'node:fs/promises'
import path from 'node:path'

import { getProjectDir } from '@leanprover/workbench-shared/node'
import { forbidden } from 'next/navigation'

import { getDb } from '@/lib/server/db'
import { canAccessProject } from '@/lib/server/util'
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

  const editorCredentials = getValidatedCredentialCookies(req.headers.get('Cookie') ?? '')
  const db = getDb()
  const project = await db.project.findUnique({
    where: { id: projectId },
    select: { id: true, isPublic: true, userId: true },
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

  for (const { userId, authSessionId } of editorCredentials) {
    if (!canAccessProject({ id: userId }, project)) continue // No access to project
    const session = await db.session.findUnique({
      where: { id: authSessionId, userId, expiresAt: { gte: new Date() } },
      select: { id: true },
    })
    if (!session) continue // Login session not valid (expired, revoked, signed out)
    return new Response(null, { status: 200, headers: { 'X-Validated-File-Path': realFilePath } })
  }

  forbidden() // No valid credential found that allows this user to access this session
}
