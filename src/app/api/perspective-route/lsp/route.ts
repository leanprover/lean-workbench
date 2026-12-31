import { headers } from 'next/headers'
import { forbidden } from 'next/navigation'

import { perspectiveAppOrigin, requestPerspectiveId, resolvePerspective } from '@/lib/server/perspective'
import { getShardCoordinator } from '@/lib/server/shardConnection'

/** Queried by Nginx to authorize a perspective origin's `/_lsp` WebSocket.
 * Starts the perspective's Lean language server if it is not running,
 * and answers with the Unix socket that reaches it in `X-Socket-Path`.
 *
 * See `nginx-app.conf.template` for the calling configuration. */
export async function GET() {
  // Perspectives are same-site with each other, so the cookie alone would let
  // another perspective's page open this WebSocket, which no CORS check governs.
  const origin = (await headers()).get('origin')
  if (origin !== perspectiveAppOrigin(await requestPerspectiveId())) forbidden()

  const perspective = await resolvePerspective()
  if (!perspective) forbidden()
  const { viewer, owner, project, config } = perspective
  const socketPath = await getShardCoordinator().ensureLeanLsp(viewer, owner, project, config.lakeRoot)
  return new Response(null, { status: 200, headers: { 'X-Socket-Path': socketPath } })
}
