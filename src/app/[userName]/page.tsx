import { compareLastAccessedDesc, zUserName } from '@leanprover/workbench-shared'
import { getProjectDir } from '@leanprover/workbench-shared/node'
import { notFound } from 'next/navigation'
import z from 'zod'

import { ProjectLink } from '@/app/components/ProjectLink'
import { requireAuth } from '@/lib/server/auth'
import { getConfig, isPublishingEnabled } from '@/lib/server/config'
import { getDb } from '@/lib/server/db'
import { listTemplates } from '@/lib/server/projectTemplate'
import { declaresApp, hasPublishManifest, viewPath } from '@/lib/server/views'

import { NewProjectForm } from './NewProjectForm'
import { ProjectRow } from './ProjectRow'
import { PublicProfile } from './PublicProfile'
import { ShowProjectDates } from './ShowProjectDates'

const zParams = z.object({
  userName: zUserName,
})

type Params = z.infer<typeof zParams>

export const instant = false

export default async function ProfileBody({ params: params_ }: { params: Promise<Params> }) {
  const parsed = zParams.safeParse(await params_)
  // 400 would be better, but RSCs can't return a Response and there is no 400 helper in Next.js.
  if (!parsed.success) notFound()
  const { userName } = parsed.data

  const viewerSession = await requireAuth()
  const cfg = getConfig()

  const db = getDb()
  const user = await db.user.findUnique({ where: { name: userName } })
  if (!user) notFound()

  if (user.id !== viewerSession.user.id) {
    return <PublicProfile viewer={viewerSession.user} user={user} />
  }

  const publishingEnabled = isPublishingEnabled(getConfig())
  const [userProjects, otherProjects] = await Promise.all([
    Promise.all(
      (
        await db.project.findMany({
          where: { userId: user.id },
          select: {
            id: true,
            name: true,
            isPublic: true,
            createdAt: true,
            perspectives: { where: { viewerId: user.id }, select: { lastAccessed: true } },
          },
          orderBy: { createdAt: 'desc' },
        })
      )
        .sort(compareLastAccessedDesc)
        .map(async p => {
          const projectDir = getProjectDir(user, p.id)
          const hasApp = await declaresApp(projectDir)
          return {
            ...p,
            // The publish page also builds apps, which needs no publishing configuration.
            canPublish: (publishingEnabled || hasApp) && (await hasPublishManifest(projectDir)),
            appUrl: hasApp ? viewPath(user.name, p.name, 'app') : undefined,
          }
        }),
    ),
    db.projectPerspective.findMany({
      where: {
        viewerId: user.id,
        project: { userId: { not: user.id }, isPublic: true },
      },
      select: {
        projectId: true,
        lastAccessed: true,
        project: { select: { id: true, name: true, createdAt: true, user: { select: { name: true } } } },
      },
      orderBy: { lastAccessed: 'desc' },
    }),
  ])

  const templates = (await listTemplates()).filter(template => template.visible)

  return (
    <>
      <h1>Projects</h1>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
        <section>
          {userProjects.length === 0 && (
            <p className='empty'>No projects yet.{templates.length > 0 && ' Create one below.'}</p>
          )}
          <ul className='action-list'>
            {userProjects.map(({ id, name, isPublic, canPublish, createdAt, perspectives, appUrl }) => (
              <li key={id}>
                <ProjectRow
                  projectId={id}
                  name={name}
                  isPublic={isPublic}
                  username={user.name}
                  canPublish={canPublish}
                  createdAt={createdAt}
                  lastAccessed={perspectives[0]?.lastAccessed ?? null}
                  appUrl={appUrl}
                />
              </li>
            ))}
          </ul>

          {templates.length > 0 && (
            <NewProjectForm
              templates={templates}
              existing={userProjects.map(({ name }) => name)}
              userName={user.name}
            />
          )}
        </section>
        {otherProjects.length > 0 && cfg.isPublicProjectSharingEnabled && (
          <section>
            <h2>Projects you’ve accessed</h2>
            <ul className='action-list'>
              {otherProjects.map(({ project, lastAccessed }) => (
                <li key={project.id}>
                  <div>
                    <div>
                      <ProjectLink ownerUsername={project.user.name} projectName={project.name} />
                    </div>
                    <ShowProjectDates createdAt={project.createdAt} lastAccessed={lastAccessed} />
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </>
  )
}
