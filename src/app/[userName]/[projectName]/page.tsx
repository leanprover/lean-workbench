import { bwrapProjectDir, zProjectName, zUserName } from '@leanprover/workbench-shared'
import { notFound } from 'next/navigation'
import { connection } from 'next/server'
import z from 'zod'

import { requireAuth } from '@/lib/server/auth'
import { getDb } from '@/lib/server/db'
import { getShardCoordinator } from '@/lib/server/shardConnection'
import { getProjectForViewer } from '@/lib/server/util'

export const instant = false

const zParams = z.object({
  userName: zUserName,
  projectName: zProjectName,
})

type Params = z.infer<typeof zParams>

export default async function EditorSession({ params: params_ }: { params: Promise<Params> }) {
  // Suspend during pre-rendering and on <Link> prefetches
  // instead of running this (expensive) handler.
  await connection()

  const parsed = zParams.safeParse(await params_)
  // 400 would be better, but RSCs can't return a Response and there is no 400 helper in Next.js.
  if (!parsed.success) notFound()
  const params = parsed.data

  const session = await requireAuth()

  const proj = await getProjectForViewer(session.user, params.userName, params.projectName)
  if (!proj) notFound() // 404 rather than 403 to avoid leaking the existence of inaccessible projects.
  const { owner, project } = proj

  const perspective = await getDb().projectPerspective.upsert({
    where: { projectId_viewerId: { viewerId: session.user.id, projectId: project.id } },
    create: { id: crypto.randomUUID(), viewerId: session.user.id, projectId: project.id, lastAccessed: new Date() },
    update: { lastAccessed: new Date() },
  })

  const coordinator = getShardCoordinator()
  // may throw to error boundary (e.g. if the project folder isn't accessible)
  await coordinator.ensureSession(session.user, owner, project, perspective.id)

  // TODO: VSC should be sandboxed but can't be opaque-origin: need a subdomain.
  return (
    <iframe
      id='editor-frame'
      src={`/_vs/${perspective.id}/?folder=${bwrapProjectDir(project.name)}`}
      className='editor-session-iframe'
    />
  )
}
