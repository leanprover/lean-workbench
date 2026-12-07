import 'server-only'

import fs from 'node:fs/promises'
import path from 'node:path'

import type { ShardManagerAPIRouter } from '@leanprover/workbench-shard-manager'
import { SHARD_MANAGER_SOCK } from '@leanprover/workbench-shared'
import { getDataDir } from '@leanprover/workbench-shared/node'
import { createTRPCClient, httpLink } from '@trpc/client'
import { Pool } from 'undici'

import { type Project } from '@/prisma/generated/client'

import { type User } from './auth'
import { getDb } from './db'

export interface UnknownEditorSession {
  perspectiveId: string
  viewerId: string
  viewerUsername: string
  projectId: string
  createdAt: Date
}

/** Admin-visible information about a running editor session. */
export interface EditorSessionInfo {
  perspectiveId: string
  viewerId: string
  viewerUsername: string
  ownerUsername: string
  projectId: string
  projectName: string
  createdAt: Date
}

const authSecret = fs
  .readFile(path.join(getDataDir(), 'shard-auth-secret'), { encoding: 'utf-8' })
  .then(token => token.trim())
  .catch((error: unknown) => {
    console.error(`Error loading secret for authenticating to shard manager`, error)
    return ''
  })
const dispatcher = new Pool('http://shard-connection-goes-over-uds/', { connect: { socketPath: SHARD_MANAGER_SOCK } })
const shardConnection = createTRPCClient<ShardManagerAPIRouter>({
  links: [
    httpLink({
      url: 'http://shard-connection-goes-over-uds/',
      headers: async () => ({ authorization: `Bearer ${await authSecret}` }),
      fetch(url, init) {
        const options = { ...(init ?? {}), dispatcher }
        return fetch(url, options)
      },
    }),
  ],
})

async function packageSetsOf(project: Project): Promise<string[]> {
  const rows = await getDb().projectPackageSet.findMany({ where: { projectId: project.id } })
  return rows.map(({ packageSet }) => packageSet)
}

export class ShardCoordinator {
  /**
   * Lease the project's shared {@link ProjectMountHandle}, building it if none exists.
   *
   * Publications use the same overlay mount as vscode sessions, and they can write to each
   * other's directories. Making this work correctly requires acquiring a lease from the
   * shard manager when we need to create a publication, and releasing it when we're done.
   * This can be somewhat simplified if and when publication-building is moved to shards.
   */
  async acquireProjectMount(owner: User, project: Project): Promise<AsyncDisposable & { readonly bindArgs: string[] }> {
    const { leaseId, bindArgs } = await shardConnection.acquireProjectMount.mutate({
      owner,
      project,
      packageSets: await packageSetsOf(project),
    })

    return {
      bindArgs,
      async [Symbol.asyncDispose]() {
        await shardConnection.releaseProjectMount.mutate({ leaseId })
      },
    }
  }

  /** Starts a session for `viewer` to read/edit `project` owned by `owner`,
   * reusing a current session if one already exists.
   * Assumes that `viewer` has permissions to view `project`.
   * Returns the path to the corresponding VSCode `iframe`. */
  async ensureSession(viewer: User, owner: User, project: Project, perspectiveId: string): Promise<void> {
    await shardConnection.ensureSession.mutate({
      viewer,
      owner,
      project,
      perspectiveId,
      packageSets: await packageSetsOf(project),
    })
  }

  /** Starts a Lean language server for `viewer` on `project` owned by `owner`, running in `lakeRoot`,
   * reusing a current one if one already exists.
   * Assumes that `viewer` has permissions to view `project`.
   * Returns the host path of the Unix socket that reaches it. */
  async ensureLeanLsp(viewer: User, owner: User, project: Project, lakeRoot: string): Promise<string> {
    const response = await shardConnection.ensureLeanLsp.mutate({
      viewer,
      owner,
      project,
      packageSets: await packageSetsOf(project),
      lakeRoot,
    })
    return response.socketPath
  }

  /** Stops the Lean language servers serving app views of the project, except `keepViewerId`'s,
   * telling each connected page `reason`. */
  async stopLeanLsps(projectId: string, reason: 'rebuilt' | 'revoked', keepViewerId?: string): Promise<void> {
    await shardConnection.stopLeanLsps.mutate({ projectId, reason, keepViewerId })
  }

  async killSession(projectId: string, perspectiveId: string): Promise<void> {
    await shardConnection.killSession.mutate({ projectId, perspectiveId })
  }

  /** Return the path to `perspectiveId`'s VS Code UDS if `userId` is allowed to view it,
   * else `undefined`. */
  async socketPathForViewer(userId: string, perspectiveId: string): Promise<string | undefined> {
    const response = await shardConnection.getSocketPath.query({ perspectiveId })
    return response?.viewerId === userId ? response.socketPath : undefined
  }

  async ensureHomeDirectory(user: User) {
    return shardConnection.ensureUserHomeDir.mutate(user)
  }

  async listSessions(): Promise<(EditorSessionInfo | UnknownEditorSession)[]> {
    const result: (EditorSessionInfo | UnknownEditorSession)[] = []
    const sessions = await shardConnection.listSessions.query()
    for (const { projectId, servers } of sessions) {
      const project = await getDb().project.findUnique({
        where: { id: projectId },
        select: { name: true, user: { select: { name: true } } },
      })
      if (!project) {
        console.error(`internal error: no database record for project with ID ${projectId}`)
      }
      for (const s of servers) {
        if (project) {
          result.push({
            perspectiveId: s.perspectiveId,
            viewerId: s.viewer.id,
            viewerUsername: s.viewer.name,
            ownerUsername: project.user.name,
            projectId,
            projectName: project.name,
            createdAt: new Date(s.createdAt),
          })
        } else {
          result.push({
            perspectiveId: s.perspectiveId,
            viewerId: s.viewer.id,
            viewerUsername: s.viewer.name,
            projectId,
            createdAt: new Date(s.createdAt),
          })
        }
      }
    }
    return result
  }
}

/* NB: if shardConnection gains any state that would need to survive HMR,
 * this object should be attached to globalThis */
const shardCoordinator = new ShardCoordinator()
export function getShardCoordinator(): ShardCoordinator {
  return shardCoordinator
}
