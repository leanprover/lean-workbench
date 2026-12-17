import { zProjectName, zUserName } from '@leanprover/workbench-shared'
import { notFound } from 'next/navigation'
import z from 'zod'

import { ErrorBox } from '@/app/components/ErrorBox'
import { getConfig } from '@/lib/server/config'
import { getDb } from '@/lib/server/db'
import { requireProjectAdmin } from '@/lib/server/util'

import { ShareControls } from './ShareControls'

export const instant = false

const zParams = z.object({
  userName: zUserName,
  projectName: zProjectName,
})

type Params = z.infer<typeof zParams>

export default async function SharePage({ params: params_ }: { params: Promise<Params> }) {
  const parsed = zParams.safeParse(await params_)
  // 400 would be better, but RSCs can't return a Response and there is no 400 helper in Next.js.
  if (!parsed.success) notFound()
  const { userName, projectName } = parsed.data

  const { owner, project } = await requireProjectAdmin(userName, projectName)
  const shares = await getDb().projectShare.findMany({
    where: { projectId: project.id },
    select: { role: true, user: { select: { id: true, name: true, displayName: true, image: true } } },
    orderBy: { createdAt: 'asc' },
  })
  const sharingEnabled = !!getConfig().isPublicProjectSharingEnabled

  return (
    <>
      <h1>Share {project.name}</h1>
      {!sharingEnabled && (
        <ErrorBox>
          Project sharing is disabled on this server. Until an administrator enables it, nobody but the owner can access
          this project, whatever is configured here.
        </ErrorBox>
      )}
      <ShareControls
        userName={owner.name}
        projectName={project.name}
        isPublic={project.isPublic}
        sharingEnabled={sharingEnabled}
        collaborators={shares.map(s => ({ ...s.user, role: s.role }))}
      />
    </>
  )
}
