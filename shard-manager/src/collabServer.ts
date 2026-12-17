import { type ChildProcess, spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'

import {
  type BaseProject,
  BWRAP_COLLAB_DATA_DIR,
  BWRAP_COLLAB_SOCK_DIR,
  bwrapProjectDir,
  COLLAB_SOCKET_FILENAME,
  type CollabAccess,
  collabTokenPath,
  collabTokensDir,
} from '@leanprover/workbench-shared'
import {
  bindReadOnly,
  bwrapStdio,
  getCollabServerDir,
  SETPRIV_BWRAP_ARGS,
  USER_GID,
  USER_UID,
  waitForFileToExist,
} from '@leanprover/workbench-shared/node'

/** Manages a collaboration server instance.
 * Non-reusable; construct a new handle to start a new server. */
export class CollabServerHandle implements AsyncDisposable {
  /** Unique ID of this `collab-server` instance. */
  readonly uuid = crypto.randomUUID()
  /** Directory in which `collab-server` places the Unix domain socket that connects it to VSCode servers. */
  readonly socketDir: string = `/tmp/collab-server-${this.uuid}/`
  /** Directory in which `collab-server` stores its private state. */
  readonly dataDir
  /** Path to the `collab-server` UDS file. */
  readonly socketPath: string = path.join(this.socketDir, COLLAB_SOCKET_FILENAME)
  /** Project that this server manages. */
  private readonly project
  /** Arguments to `bwrap` that bind the project directory. Placed at the end. */
  private readonly projectBindArgs

  constructor(project: BaseProject, projectBindArgs: string[], dataDir: string) {
    this.project = project
    this.projectBindArgs = projectBindArgs
    this.dataDir = dataDir
  }

  /** The `bwrap` process. Defined iff the process is running. */
  private proc: ChildProcess | undefined
  /** Defined after {@link start} has been called. */
  private starting: Promise<void> | undefined
  /** Defined after {@link Symbol.asyncDispose} has been called. */
  private disposing: Promise<void> | undefined
  /** Resources allocated for the server. */
  private disposables = new AsyncDisposableStack()

  private get description(): string {
    return `collab-server ${this.uuid} (project '${this.project.id}')`
  }

  /** Signal the server to start.
   * The returned promise resolves when the server is ready
   * and has created its UDS file.
   * Throws if the server fails to start or set up.
   * Repeated calls (with any arguments) produce the same promise. */
  async start() {
    if (this.starting) return this.starting
    if (this.disposing) {
      throw new Error(`Tried to start ${this.description} after dispose.`)
    }
    this.starting = (async () => {
      await fs.mkdir(this.dataDir, { recursive: true })
      await fs.chown(this.dataDir, USER_UID, USER_GID)
      // Tokens from earlier runs belong to sessions that no longer exist.
      // The directory stays owned by the shard manager: the server only reads it.
      await fs.rm(collabTokensDir(this.dataDir), { recursive: true, force: true })
      await fs.mkdir(collabTokensDir(this.dataDir))
      await fs.mkdir(this.socketDir, { recursive: true })
      await fs.chown(this.socketDir, USER_UID, USER_GID)
      this.disposables.defer(async () => {
        await fs.rm(this.socketDir, { recursive: true, force: true })
      })

      const sandboxProjectDir = bwrapProjectDir(this.project.name)
      const proc = spawn(
        'setpriv',
        // prettier-ignore
        [
          ...SETPRIV_BWRAP_ARGS,
          // We don't need internet access.
          '--unshare-net',
          ...bindReadOnly(getCollabServerDir()),
          '--bind', this.dataDir, BWRAP_COLLAB_DATA_DIR,
          '--bind', this.socketDir, BWRAP_COLLAB_SOCK_DIR,
          ...this.projectBindArgs,
          '--', 
          '/usr/bin/node',
          path.join(getCollabServerDir(), 'dist', 'server.js'),
          sandboxProjectDir,
        ],
        { stdio: await bwrapStdio() },
      )
      proc.on('error', err => {
        console.error(`error in ${this.description}: ${String(err)}`)
      })
      this.proc = proc

      await Promise.race([
        // Reject if errors occur or server shuts down before UDS is bound.
        new Promise<void>((_, reject) => {
          proc.once('error', err => {
            reject(err)
          })
          proc.once('close', () => {
            this.proc = undefined
            reject(new Error(`${this.description} exited before creating UDS`))
          })
        }),
        waitForFileToExist(path.join(this.socketDir, COLLAB_SOCKET_FILENAME), {
          description: `${this.description} binding the unix domain socket`,
        }),
      ])
    })()
    await this.starting
  }

  /** Let an editor session presenting {@link token} connect, with the given access. */
  async registerToken(token: string, access: CollabAccess) {
    await fs.writeFile(collabTokenPath(this.dataDir, token), access)
  }

  async unregisterToken(token: string) {
    await fs.rm(collabTokenPath(this.dataDir, token), { force: true })
  }

  /** Add a callback to the LIFO {@link AsyncDisposableStack} that runs on `dispose()`
   * (after the process has exited).
   * The callback runs immediately if the handle was already disposed. */
  addDisposable(f: () => Promise<void>) {
    if (this.disposables.disposed) {
      f().catch((err: unknown) => console.error(`Cleanup failed for ${this.description}`, err))
    } else {
      this.disposables.defer(f)
    }
  }

  /** Signal the server to shut down and clean up allocated resources.
   * The returned promise resolves when cleanup has completed.
   * Repeated calls produce the same promise.
   * Must be invoked after a `start()` failure. */
  async [Symbol.asyncDispose]() {
    if (this.disposing) return this.disposing
    this.disposing = (async () => {
      if (this.starting) {
        await this.starting.catch(() => {})
        const proc = this.proc
        if (proc) {
          await new Promise<void>(resolve => {
            proc.once('close', resolve)
            proc.kill()
          })
        }
      }
      await this.disposables.disposeAsync()
    })()
    await this.disposing
  }
}
