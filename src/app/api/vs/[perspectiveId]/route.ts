import { getUserSession } from '@/lib/server/auth'
import { getConfig } from '@/lib/server/config'
import { isPerspectiveValidForUser } from '@/lib/server/util'
import { editorCredentialSetCookie } from '@/lib/server/vscAuth'

/** Redirect the iframe to the correct editor host (TODO: with same-site credentials) */
export async function GET(_req: Request, context: RouteContext<'/api/vs/[perspectiveId]'>) {
  const headers = { 'Cache-Control': 'no-store' }
  const session = await getUserSession()
  if (!session) return new Response(`Not logged in. Reload the project page.`, { status: 401, headers })

  const { perspectiveId } = await context.params
  if (!(await isPerspectiveValidForUser(session.user.id, perspectiveId))) {
    return new Response('Not found', { status: 404, headers })
  }

  const cfg = getConfig()
  const url = new URL(cfg.baseUrl)
  url.hostname = `vsc-${perspectiveId}.${url.hostname}`

  return new Response(null, {
    status: 303,
    headers: {
      ...headers,
      Location: url.toString(),
      'Set-Cookie': editorCredentialSetCookie({ userId: session.user.id, authSessionId: session.session.id }),
    },
  })
}
