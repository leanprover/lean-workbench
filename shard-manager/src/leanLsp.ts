import { type ChildProcess, spawn, type StdioOptions } from 'node:child_process'
import fs from 'node:fs/promises'
import { createServer } from 'node:http'
import path from 'node:path'

import { type BaseProject, type BaseUser, bwrapProjectDir, errorStr } from '@leanprover/workbench-shared'
import {
  bindReadOnly,
  bwrapHomeDir,
  bwrapStdio,
  getElanDir,
  SETPRIV_BWRAP_ARGS,
} from '@leanprover/workbench-shared/node'
import { type WebSocket, WebSocketServer } from 'ws'

import { buildProjectMount } from './projectMount.ts'
import { lspServers, mounts } from './state.ts'

/** How long a handle survives with no WebSocket attached before reclaiming itself. */
const LSP_IDLE_TIMEOUT_MS = 5 * 60_000

/** How many `lake serve` processes may run at once across all perspectives. */
const MAX_LAKE_SERVES = 100

/** WebSocket close code sent when a newer connection takes over a perspective's Lean server.
 * In the 4000-4999 range RFC 6455 reserves for applications.
 * When a websocket is closed for this reason, the client should not try to immediately reconnect.
 * Otherwise the old client and the new client would endlessly compete for the connection. */
const WS_DISPLACED = 4000

/** WebSocket close code sent when the project's app was rebuilt.
 * A client closed this way should offer to reload, to pick up the new build. */
const WS_REBUILT = 4001

/** Why {@link stopLeanLsps} stops servers, and what it tells their clients. */
const STOP_REASONS = {
  rebuilt: [WS_REBUILT, 'This app was rebuilt. Reload to use the new build.'],
} as const

/** WebSocket close code, from RFC 6455 section 7.4.1. */
const WS_TRY_AGAIN_LATER = 1013

/** Running `lake serve` count, against {@link MAX_LAKE_SERVES}. */
let lakeServes = 0

/** Bridge a WebSocket to a `lake serve` child's stdio.
 *
 * The browser exchanges one JSON-RPC message per WebSocket frame,
 * while `lake serve` speaks `Content-Length`-framed JSON-RPC over stdio.
 * Returns the function that unbinds both directions. */
function bridge(ws: WebSocket, proc: ChildProcess): () => void {
  let stdoutBuf = Buffer.alloc(0)
  let failed = false

  // A stdio stream we cannot frame is unrecoverable:
  // skipping ahead to the next parsable header would silently drop whole messages.
  // Closing the socket runs the caller's teardown, which kills the process.
  const fail = (why: string) => {
    failed = true
    const head = JSON.stringify(stdoutBuf.subarray(0, 200).toString('utf-8'))
    console.error(`[LeanLspHandle] ${why}; closing connection. Buffer began with ${head}`)
    stdoutBuf = Buffer.alloc(0)
    ws.close(1011, 'LSP stream desynchronized')
  }

  const onStdout = (chunk: Buffer) => {
    if (failed) return
    stdoutBuf = Buffer.concat([stdoutBuf, chunk])
    for (;;) {
      const headerEnd = stdoutBuf.indexOf('\r\n\r\n')
      if (headerEnd === -1) return
      const lengthMatch = stdoutBuf
        .subarray(0, headerEnd)
        .toString('ascii')
        .match(/Content-Length:\s*(\d+)/i)
      if (!lengthMatch) {
        fail('read a header carrying no Content-Length')
        return
      }
      const bodyStart = headerEnd + 4
      const bodyEnd = bodyStart + Number(lengthMatch[1])
      if (stdoutBuf.length < bodyEnd) return
      ws.send(stdoutBuf.subarray(bodyStart, bodyEnd).toString('utf-8'))
      stdoutBuf = stdoutBuf.subarray(bodyEnd)
    }
  }

  const onMessage = (data: Buffer) => {
    proc.stdin!.write(`Content-Length: ${data.byteLength}\r\n\r\n`)
    proc.stdin!.write(data)
  }

  proc.stdout!.on('data', onStdout)
  ws.on('message', onMessage)
  return () => {
    proc.stdout!.off('data', onStdout)
    ws.off('message', onMessage)
  }
}

/** A Lean language server (`lake serve`) on a project for one viewer,
 * reached as a WebSocket on a Unix socket.
 * Non-reusable; construct a new handle to start a new endpoint.
 *
 * At most one WebSocket is attached at a time, each with its own `lake serve`;
 * a new connection displaces the old one with close code {@link WS_DISPLACED}.
 *
 * With no socket attached for {@link LSP_IDLE_TIMEOUT_MS},
 * the handle disposes itself. */
export class LeanLspHandle implements AsyncDisposable {
  readonly uuid = crypto.randomUUID()
  /** Directory holding the bridge UDS file. */
  readonly socketDir = `/tmp/lsp-${this.uuid}/`
  /** Host path to the bridge UDS file. */
  readonly socketPath = path.join(this.socketDir, 'lsp.sock')
  readonly createdAt = new Date()

  readonly viewer
  readonly project
  /** Project-relative directory in which `lake serve` runs. */
  readonly lakeRoot
  /** Called as soon as disposal begins. */
  private readonly onDispose

  constructor(viewer: BaseUser, project: BaseProject, lakeRoot: string, onDispose: () => void) {
    this.viewer = viewer
    this.project = project
    this.lakeRoot = lakeRoot
    this.onDispose = onDispose
    const { promise, resolve, reject } = Promise.withResolvers<void>()
    this.started = promise
    this.resolveStarted = resolve
    this.rejectStarted = reject
    // Like a handle whose connection closed, a handle that never makes a successful connection is disposed after the idle timeout.
    this.armIdleTimer()
  }

  private startCalled = false
  /** Resolves once the bridge socket is listening; rejects on startup failure. */
  readonly started: Promise<void>
  private readonly resolveStarted: () => void
  private readonly rejectStarted: (err: unknown) => void

  /** `bwrap` args binding the project directory, applied to each connection's `lake serve`. */
  private projectBindArgs: string[] = []
  /** `stdio` for each connection's `lake serve`. */
  private lakeServeStdio: StdioOptions = []
  /** The attached socket and the teardown that unbinds it, kills its process, and closes it. */
  private connection: { ws: WebSocket; teardown: () => void } | undefined
  private idleTimer: ReturnType<typeof setTimeout> | undefined
  private disposing: Promise<void> | undefined
  private disposables = new AsyncDisposableStack()

  private get description(): string {
    return `lean-lsp ${this.uuid} (project ${this.project.id}, viewer ${this.viewer.id})`
  }

  private armIdleTimer(): void {
    if (this.disposing) return
    this.idleTimer ??= setTimeout(() => void this[Symbol.asyncDispose](), LSP_IDLE_TIMEOUT_MS).unref()
  }

  private disarmIdleTimer(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = undefined
  }

  /** Signal the endpoint to start listening. May only be called once; await {@link started}. */
  start(
    /** Arguments to `bwrap` that bind the project directory. */
    projectBindArgs: string[],
  ): void {
    if (this.startCalled) throw new Error(`Tried to start ${this.description} more than once.`)
    if (this.disposing) throw new Error(`${this.description} was disposed before start.`)
    this.startCalled = true
    this.projectBindArgs = projectBindArgs
    ;(async () => {
      this.lakeServeStdio = await bwrapStdio(['pipe', 'pipe', 'inherit'])
      await fs.mkdir(this.socketDir, { recursive: true })
      this.disposables.defer(() => fs.rm(this.socketDir, { recursive: true, force: true }))

      const wss = new WebSocketServer({ noServer: true })
      const httpServer = createServer()
      httpServer.on('upgrade', (req, socket, head) => {
        wss.handleUpgrade(req, socket, head, ws => this.handleConnection(ws))
      })
      this.disposables.defer(async () => {
        this.connection?.teardown()
        await new Promise<void>(resolve => httpServer.close(() => resolve()))
      })

      await new Promise<void>((resolve, reject) => {
        httpServer.once('error', reject)
        httpServer.listen(this.socketPath, resolve)
      })
    })().then(this.resolveStarted, this.rejectStarted)
  }

  /** Spawn a `lake serve` inside a sandbox with the project read-only. */
  private spawnLakeServe(): ChildProcess {
    const elanDir = getElanDir()
    // The viewer runs the owner's Lean code here,
    // so the home is scratch space rather than the viewer's persistent home.
    const homeDir = bwrapHomeDir(this.viewer.name)
    return spawn(
      'setpriv',
      // prettier-ignore
      [
        ...SETPRIV_BWRAP_ARGS,
        '--unshare-net',
        ...bindReadOnly(elanDir),
        '--tmpfs', homeDir,
        '--setenv', 'HOME', homeDir,
        '--setenv', 'ELAN_HOME', elanDir,
        '--setenv', 'PATH', `${elanDir}/bin:/usr/local/bin:/usr/bin:/bin`,
        // The overlay mount makes `lake`'s dependency clones look dubiously owned to Git
        // (CVE-2022-24765); see the same workaround in `VscodeServerHandle.start`.
        '--setenv', 'GIT_CONFIG_COUNT', '1',
        '--setenv', 'GIT_CONFIG_KEY_0', 'safe.directory',
        '--setenv', 'GIT_CONFIG_VALUE_0', '*',
        // Same Lake cache settings as `VscodeServerHandle.start`.
        '--setenv', 'LAKE_ARTIFACT_CACHE', 'false',
        '--setenv', 'LAKE_CACHE_DIR', path.join(bwrapProjectDir(this.project.name), '.cache'),
        '--setenv', 'LEAN_EXPERIMENTAL_CHECK_FOR_MEMORY_BACKED_ILEANS', 'true',
        ...this.projectBindArgs,
        '--chdir', path.join(bwrapProjectDir(this.project.name), this.lakeRoot),
        '--',
        path.join(elanDir, 'bin', 'lake'), 'serve',
      ],
      { stdio: this.lakeServeStdio },
    )
  }

  /** Give a new connection its own `lake serve`, tearing both down when either ends. */
  private handleConnection(ws: WebSocket): void {
    ws.on('error', err => console.error(`socket error in ${this.description}: ${errorStr(err)}`))

    // Displace first, so a client that is merely reconnecting frees its own slot
    // and is never refused in favour of itself.
    this.connection?.ws.close(WS_DISPLACED, 'This app was opened again elsewhere.')
    this.connection?.teardown()

    if (lakeServes >= MAX_LAKE_SERVES) {
      console.warn(`${this.description}: refused, ${lakeServes} Lean servers already running`)
      ws.close(WS_TRY_AGAIN_LATER, 'Too many Lean servers are running right now.')
      return
    }

    this.disarmIdleTimer()
    const proc = this.spawnLakeServe()
    lakeServes++
    const unbind = bridge(ws, proc)
    let torn = false
    const teardown = () => {
      if (torn) return
      torn = true
      lakeServes--
      if (this.connection?.ws === ws) {
        this.connection = undefined
        this.armIdleTimer()
      }
      unbind()
      proc.kill()
      ws.close(1011, 'The Lean server exited.')
    }
    this.connection = { ws, teardown }
    // Any stream error ends the connection; unhandled, it would crash the shard manager.
    // These stay attached after teardown: a write already buffered for `stdin` can fail with EPIPE once the process is killed.
    const onError = (source: string) => (err: unknown) => {
      console.error(`${source} error in ${this.description}: ${errorStr(err)}`)
      teardown()
    }
    proc.on('error', onError('process'))
    proc.stdin!.on('error', onError('stdin'))
    proc.stdout!.on('error', onError('stdout'))
    ws.on('error', teardown)
    proc.on('close', teardown)
    ws.on('close', teardown)
  }

  /** Add a callback to the LIFO {@link AsyncDisposableStack} that runs on disposal. */
  addDisposable(f: () => Promise<void>) {
    this.disposables.defer(f)
  }

  /** Close the attached socket, if any, with `code` and `reason`, then shut down. */
  async close(code: number, reason: string): Promise<void> {
    this.connection?.ws.close(code, reason)
    await this[Symbol.asyncDispose]()
  }

  /** Shut the endpoint down and release its resources.
   * Repeated calls produce the same promise. Must be invoked after a `start()` failure. */
  async [Symbol.asyncDispose]() {
    if (this.disposing) return this.disposing
    this.onDispose()
    this.disarmIdleTimer()
    this.disposing = (async () => {
      if (this.startCalled) {
        await this.started.catch(() => {})
      } else {
        this.rejectStarted(new Error(`${this.description} was disposed before start.`))
      }
      await this.disposables.disposeAsync()
    })()
    await this.disposing
  }
}

/** Stops the Lean language servers serving app views of `projectId`,
 * telling each connected client `reason`. */
export async function stopLeanLsps(projectId: string, reason: keyof typeof STOP_REASONS): Promise<void> {
  // Closing a handle removes it from `lspServers` before its first `await`.
  const handles = lspServers.get(projectId) ?? []
  const [code, message] = STOP_REASONS[reason]
  await Promise.all(handles.map(h => h.close(code, message)))
}

/** Starts a Lean language server for `viewer` on `project` owned by `owner`,
 * reusing a current one if it runs in the same `lakeRoot`.
 * Assumes that `viewer` has permissions to view `project`.
 * Returns the host path of its Unix socket. */
export async function ensureLeanLsp(
  viewer: BaseUser,
  owner: { id: string; name: string },
  project: BaseProject,
  packageSets: string[],
  lakeRoot: string,
): Promise<string> {
  const projectHandles = lspServers.get(project.id) ?? []
  const handle = projectHandles.find(h => h.viewer.id === viewer.id && h.lakeRoot === lakeRoot)
  if (handle) {
    await handle.started
    return handle.socketPath
  }

  await using stack = new AsyncDisposableStack()
  const created = stack.use(
    new LeanLspHandle(viewer, project, lakeRoot, () => {
      lspServers.set(
        project.id,
        (lspServers.get(project.id) ?? []).filter(h => h !== created),
      )
    }),
  )
  // Store before any `await` so that concurrent calls for the same viewer reuse this handle.
  lspServers.set(project.id, [...projectHandles, created])

  // Sharing the project's mount with editor sessions is required:
  // a second overlay on the same upper directory would corrupt the project.
  const lease = await mounts.acquire(project.id, () => buildProjectMount(owner, project, packageSets))
  created.addDisposable(async () => lease[Symbol.asyncDispose]())

  created.start(lease.value.readOnlyBindArgs)
  await created.started

  stack.move()
  return created.socketPath
}
