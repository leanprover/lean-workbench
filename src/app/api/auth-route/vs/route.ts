import { forbidden } from 'next/navigation'

import { requireAuth } from '@/lib/server/auth'
import { getShardCoordinator } from '@/lib/server/shardConnection'

/** Queried by Nginx to ensure the sending user can access the given editor session.
 * Any 2xx response counts for successful authentication,
 * whereas other codes cause Nginx to reject the original request. */
export async function GET(req: Request) {
  const uri = req.headers.get('x-auth-uri') ?? ''
  const match = uri.match(/^\/_vs\/([^/]+)\/.*$/)
  if (!match) forbidden()
  const perspectiveId = match[1]!
  const userSession = await requireAuth()
  const socketPath = await getShardCoordinator().socketPathForViewer(userSession.user.id, perspectiveId)
  if (!socketPath) forbidden()
  return new Response(null, { status: 200, headers: { 'X-Socket-Path': socketPath } })
}
