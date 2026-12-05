import { vscSocketPath } from '@leanprover/workbench-shared/node'
import { forbidden } from 'next/navigation'

import { getDb } from '@/lib/server/db'
import { canAccessProject } from '@/lib/server/util'
import { getValidatedCredentialCookies } from '@/lib/server/vscAuth'

/** Queried by Nginx to ensure the sending user can access the given editor session.
 * Any 2xx response counts for successful authentication, and includes `X-Socket-Path`, the actual editor socket.
 * Other codes cause Nginx to reject the original request; Nginx treats 404 as an error and turns it into a 500. */
export async function GET(req: Request) {
  const perspectiveId = req.headers.get('X-Perspective-Id') ?? ''

  const editorCredentials = getValidatedCredentialCookies(req.headers.get('Cookie') ?? '')
  const db = getDb()
  const perspective = await db.projectPerspective.findUnique({
    where: { id: perspectiveId },
    select: {
      viewer: { select: { id: true } },
      project: { select: { userId: true, isPublic: true } },
    },
  })
  if (!perspective) return forbidden() // Project (or perspective) was deleted or bogus

  for (const { userId, authSessionId } of editorCredentials) {
    if (userId !== perspective.viewer.id) continue // This is another user's perspective
    if (!canAccessProject(perspective.viewer, perspective.project)) continue // Access through this perspective was revoked
    const session = await db.session.findUnique({
      where: { id: authSessionId, userId, expiresAt: { gte: new Date() } },
      select: { id: true },
    })
    if (!session) continue // Login session not valid (expired, revoked, signed out)
    return new Response(null, { status: 200, headers: { 'X-Socket-Path': vscSocketPath(perspectiveId) } })
  }

  // No valid credential found that allows this user to access this session
  return forbidden()
}
