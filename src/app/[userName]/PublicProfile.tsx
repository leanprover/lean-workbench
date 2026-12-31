import { type BaseUser, compareLastAccessedDesc } from '@leanprover/workbench-shared'
import { getProjectDir } from '@leanprover/workbench-shared/node'
import Link from 'next/link'

import { AvatarIcon } from '@/app/components/AvatarIcon'
import { getConfig } from '@/lib/server/config'
import { getDb } from '@/lib/server/db'
import { declaresApp, viewPath } from '@/lib/server/views'

import { AppLink } from './AppLink'
import { ShowProjectDates } from './ShowProjectDates'

interface PublicProfileProps {
  viewer: BaseUser
  user: BaseUser
}

export async function PublicProfile({ viewer, user }: PublicProfileProps) {
  const db = getDb()
  const cfg = getConfig()

  const projects = !cfg.isPublicProjectSharingEnabled
    ? [] // Show nothing if project sharing is not enabled
    : await Promise.all(
        (
          await db.project.findMany({
            where: { userId: user.id, OR: [{ isPublic: true }, { shares: { some: { userId: viewer.id } } }] },
            select: {
              id: true,
              name: true,
              perspectives: {
                where: { viewerId: viewer.id },
                select: { id: true, lastAccessed: true },
              },
              createdAt: true,
            },
            orderBy: { createdAt: 'desc' },
          })
        )
          .sort(compareLastAccessedDesc)
          .map(async ({ id, name, perspectives, createdAt }) => ({
            id,
            name,
            createdAt,
            lastAccessed: perspectives[0]?.lastAccessed ?? null,
            appUrl: (await declaresApp(getProjectDir(user, id))) ? viewPath(user.name, name, 'app') : undefined,
          })),
      )

  return (
    <>
      <div style={{ display: 'grid', gap: '1rem', gridTemplateColumns: 'max-content 1fr' }}>
        <div style={{ position: 'relative' }}>
          <AvatarIcon user={user} size={128} />
        </div>
        <div>
          <h1>{user.displayName ?? user.name}</h1>
          Username: <code>{user.name}</code>
        </div>
      </div>

      {projects.length > 0 && (
        <>
          <h2>Projects</h2>
          <ul className='action-list'>
            {projects.map(p => (
              <li key={p.id}>
                <div>
                  <div>
                    <Link href={`/${user.name}/${encodeURIComponent(p.name)}`}>{p.name}</Link>
                    <AppLink url={p.appUrl} />
                  </div>
                  <ShowProjectDates createdAt={p.createdAt} lastAccessed={p.lastAccessed} />
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  )
}
