import { zProjectName, zUserName } from '@leanprover/workbench-shared'
import z from 'zod'

import { getUserSession } from '@/lib/server/auth'
import { getFilePreviewUrl, getProjectForViewer } from '@/lib/server/util'
import { editorCredentialSetCookie } from '@/lib/server/vscAuth'

const zParams = z.object({
  userName: zUserName,
  projectName: zProjectName,
  /** Project-relative path to the file to preview, split into URL segments. */
  relPath: z
    .array(z.string().refine(s => !['', '.', '..'].includes(s) && !s.includes('/'), 'Invalid path segment'))
    .min(1),
})

type Params = z.infer<typeof zParams>

/** Redirect to a `file-<projectId>.` origin serving a file in the project folder.
 * Access control is currently the same as for editing the project. */
export async function GET(_req: Request, { params }: { params: Promise<Params> }) {
  const parsed = zParams.safeParse(await params)
  if (!parsed.success) return new Response(parsed.error.issues[0]!.message, { status: 400 })

  const headers = { 'Cache-Control': 'no-store' }
  const session = await getUserSession()
  if (!session) return new Response(`Not logged in. Reload the project page.`, { status: 401, headers })

  const { userName, projectName, relPath: relPathSegs } = parsed.data

  const proj = await getProjectForViewer(session.user, userName, projectName)

  if (!proj) {
    // 404 rather than 403 to avoid leaking the existence of inaccessible projects.
    return new Response('Not found', { status: 404, headers })
  }

  return new Response(null, {
    status: 303,
    headers: {
      ...headers,
      Location: getFilePreviewUrl(proj.project.id, '/' + relPathSegs.map(encodeURIComponent).join('/')).toString(),
      'Set-Cookie': editorCredentialSetCookie({ userId: session.user.id, authSessionId: session.session.id }),
    },
  })
}
