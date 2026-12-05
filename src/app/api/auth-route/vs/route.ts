import { vscSocketPath } from '@leanprover/workbench-shared/node'
import { forbidden } from 'next/navigation'

import { requireAuth } from '@/lib/server/auth'
import { getDb } from '@/lib/server/db'
import { canAccessProject } from '@/lib/server/util'

/** Queried by Nginx to ensure the sending user can access the given editor session.
 * Any 2xx response counts for successful authentication,
 * whereas other codes cause Nginx to reject the original request. */
export async function GET(req: Request) {
  const uri = req.headers.get('x-auth-uri') ?? ''
  const match = uri.match(/^\/_vs\/([^/]+)\/.*$/)
  if (!match) forbidden()
  const perspectiveId = match[1]!
  const userSession = await requireAuth()
  const db = getDb()
  const perspective = await db.projectPerspective.findUnique({
    where: { id: perspectiveId },
    select: {
      viewer: { select: { id: true } },
      project: { select: { userId: true, isPublic: true } },
    },
  })
  if (!perspective) forbidden() // Project (or perspective) was deleted or bogus
  if (userSession.user.id !== perspective.viewer.id) forbidden() // This is another user's perspective
  if (!canAccessProject(perspective.viewer, perspective.project)) forbidden() // Access through this perspective was revoked
  return new Response(null, { status: 200, headers: { 'X-Socket-Path': vscSocketPath(perspectiveId) } })
}
