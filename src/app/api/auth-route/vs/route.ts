import { vscSocketPath } from '@leanprover/workbench-shared/node'
import { forbidden } from 'next/navigation'

import { getDb } from '@/lib/server/db'
import { canAccessProject, projectAccessSelect } from '@/lib/server/util'
import { getValidatedCredentialCookies } from '@/lib/server/vscAuth'

/** Queried by Nginx to ensure the sending user can access the given editor session.
 * Any 2xx response counts for successful authentication, and includes `X-Socket-Path`, the actual editor socket.
 * Other codes cause Nginx to reject the original request; Nginx treats 404 as an error and turns it into a 500. */
export async function GET(req: Request) {
  const perspectiveId = req.headers.get('X-Perspective-Id') ?? ''

  const db = getDb()
  const perspective = await db.projectPerspective.findUnique({
    where: { id: perspectiveId },
    select: {
      viewer: { select: { id: true } },
      project: { select: projectAccessSelect },
    },
  })
  if (!perspective) forbidden() // Project (or perspective) was deleted or bogus
  if (!canAccessProject(perspective.viewer, perspective.project)) forbidden() // Access through this perspective was revoked
  const editorCredentials = await getValidatedCredentialCookies(req.headers.get('Cookie') ?? '')
  if (!editorCredentials.some(({ userId }) => userId === perspective.viewer.id)) forbidden() // Credentials not valid for this perspective
  return new Response(null, { status: 200, headers: { 'X-Socket-Path': vscSocketPath(perspectiveId) } })
}
