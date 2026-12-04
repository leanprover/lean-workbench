import { vscSocketPath } from '@leanprover/workbench-shared/node'
import { forbidden } from 'next/navigation'

/** Queried by Nginx to ensure the sending user can access the given editor session.
 * Any 2xx response counts for successful authentication,
 * whereas other codes cause Nginx to reject the original request. */
export async function GET(req: Request) {
  const perspectiveId = req.headers.get('X-Perspective-Id')
  if (!perspectiveId) forbidden()

  // TODO: CHECK THAT THE REQUESTER HAS A CREDENTIAL FOR THIS PERSPECTIVE!

  return new Response(null, { status: 200, headers: { 'X-Socket-Path': vscSocketPath(perspectiveId) } })
}
