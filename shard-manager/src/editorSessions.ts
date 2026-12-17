import crypto from 'node:crypto'

import type { BaseProject, BaseUser } from '@leanprover/workbench-shared'
import { getProjectCollabDir } from '@leanprover/workbench-shared/node'

import { CollabServerHandle } from './collabServer.ts'
import { buildProjectMount, readOnlyBindArgs } from './projectMount.ts'
import { collabServers, mounts, vscServers } from './state.ts'
import { VscodeServerHandle } from './vscodeServer.ts'

/** Starts a session for `viewer` to read (and, if `writable`, edit) `project` owned by `owner`,
 * reusing a current session if one already exists.
 * Assumes that `viewer` has permissions to view `project`. */
export async function ensureSession(
  viewer: BaseUser,
  owner: { id: string; name: string },
  project: BaseProject,
  packageSets: string[],
  perspectiveId: string,
  writable: boolean,
): Promise<void> {
  const projectSessions = vscServers.get(project.id) ?? []
  let vscServer = projectSessions.find(s => s.viewer.id === viewer.id)
  if (vscServer) {
    await vscServer.started
  } else {
    await using stack = new AsyncDisposableStack()
    const collabToken = crypto.randomBytes(32).toString('hex')

    // Suffices to put `vscServer` on the stack:
    // all other resources are added as disposables to `vscServer`.
    vscServer = stack.use(
      new VscodeServerHandle({
        viewer,
        owner,
        project,
        perspectiveId,
        writable,
        collabToken,
        removeServerFromMap() {
          vscServers.set(
            project.id,
            (vscServers.get(project.id) ?? []).filter(s => s !== vscServer),
          )
        },
      }),
    )
    // Store before any `await` so that concurrent calls for the same viewer reuse this handle.
    vscServers.set(project.id, [...projectSessions, vscServer])

    const acquireMount = () => mounts.acquire(project.id, () => buildProjectMount(owner, project, packageSets))

    const collabServerLease = await collabServers.acquire(project.id, async () => {
      const collabMountLease = await acquireMount()
      const dataDir = getProjectCollabDir(owner, project.id)
      const collab = new CollabServerHandle(project, collabMountLease.value.bindArgs, dataDir)
      collab.addDisposable(async () => collabMountLease[Symbol.asyncDispose]())
      return collab
    })
    vscServer.addDisposable(async () => collabServerLease[Symbol.asyncDispose]())

    const vscMountLease = await acquireMount()
    vscServer.addDisposable(async () => vscMountLease[Symbol.asyncDispose]())

    const collab = collabServerLease.value
    await collab.start()
    await collab.registerToken(collabToken, writable ? 'rw' : 'ro')
    vscServer.addDisposable(() => collab.unregisterToken(collabToken))

    const bindArgs = vscMountLease.value.bindArgs
    vscServer.start(writable ? bindArgs : readOnlyBindArgs(bindArgs), collabServerLease.value.socketDir)
    await vscServer.started

    // Resources allocated successfully, dispose later when the session actually exits.
    stack.move()
  }
}
