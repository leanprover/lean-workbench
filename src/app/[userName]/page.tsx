import { compareLastAccessedDesc, zUserName } from '@leanprover/workbench-shared'
import { getProjectDir } from '@leanprover/workbench-shared/node'
import { type Route } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import z from 'zod'

import { ProjectLink } from '@/app/components/ProjectLink'
import { requireAuth } from '@/lib/server/auth'
import { getConfig, isPublishingEnabled } from '@/lib/server/config'
import { getDb } from '@/lib/server/db'
import { listTemplates } from '@/lib/server/projectTemplate'
import { hasPublishManifest } from '@/lib/server/views'

import { ROLE_LABELS } from './[projectName]/share/ShareControls'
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

  const canPublishHere = isPublishingEnabled(getConfig())
  const [userProjects, otherProjects] = await Promise.all([
    Promise.all(
      (
        await db.project.findMany({
          where: { userId: user.id },
          select: {
            id: true,
            name: true,
            isPublic: true,
            _count: { select: { shares: true } },
            createdAt: true,
            perspectives: { where: { viewerId: user.id }, select: { lastAccessed: true } },
          },
          orderBy: { createdAt: 'desc' },
        })
      )
        .sort(compareLastAccessedDesc)
        .map(async p => ({
          ...p,
          canPublish: canPublishHere && (await hasPublishManifest(getProjectDir(user, p.id))),
        })),
    ),
    // Projects shared with this user, plus public projects they have opened before.
    db.project
      .findMany({
        where: {
          userId: { not: user.id },
          OR: [
            { shares: { some: { userId: user.id } } },
            { isPublic: true, perspectives: { some: { viewerId: user.id } } },
          ],
        },
        select: {
          id: true,
          name: true,
          createdAt: true,
          user: { select: { name: true } },
          shares: { where: { userId: user.id }, select: { role: true } },
          perspectives: { where: { viewerId: user.id }, select: { lastAccessed: true } },
        },
        orderBy: { createdAt: 'desc' },
      })
      .then(projects => projects.sort(compareLastAccessedDesc)),
  ])

  const templates = (await listTemplates()).filter(template => template.visible)

  return (
    <>
      <h1>Projects</h1>
      <section>
        {userProjects.length === 0 && (
          <p className='empty'>No projects yet.{templates.length > 0 && ' Create one below.'}</p>
        )}
        <ul className='action-list'>
          {userProjects.map(({ id, name, isPublic, _count, canPublish, createdAt, perspectives }) => (
            <li key={id}>
              <ProjectRow
                projectId={id}
                name={name}
                isPublic={isPublic}
                shareCount={_count.shares}
                username={user.name}
                canPublish={canPublish}
                createdAt={createdAt}
                lastAccessed={perspectives[0]?.lastAccessed ?? null}
              />
            </li>
          ))}
        </ul>

        {templates.length > 0 && (
          <NewProjectForm templates={templates} existing={userProjects.map(({ name }) => name)} userName={user.name} />
        )}
      </section>
      {otherProjects.length > 0 && cfg.isPublicProjectSharingEnabled && (
        <section>
          <h2>Other projects</h2>
          <ul className='action-list'>
            {otherProjects.map(project => {
              const role = project.shares[0]?.role ?? 'view'
              return (
                <li key={project.id}>
                  <div>
                    <div>
                      <ProjectLink ownerUsername={project.user.name} projectName={project.name} />
                      <span style={{ color: '#90a4ae', marginLeft: '0.5rem' }}>{ROLE_LABELS[role]}</span>
                    </div>
                    <ShowProjectDates
                      createdAt={project.createdAt}
                      lastAccessed={project.perspectives[0]?.lastAccessed ?? null}
                    />
                  </div>
                  {role === 'admin' && (
                    <div className='actions'>
                      <Link
                        className='button'
                        href={`/${project.user.name}/${encodeURIComponent(project.name)}/share` as Route}
                      >
                        Sharing
                      </Link>
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        </section>
      )}
    </>
  )
}
