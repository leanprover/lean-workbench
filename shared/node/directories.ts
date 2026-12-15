import fs from 'node:fs'
import path from 'node:path'

// --- Directories ---

export function getDataDir(): string {
  if (!process.env.LEAN_WORKBENCH_DATA_DIR) {
    throw new Error('Environment variable LEAN_WORKBENCH_DATA_DIR must be set.')
  }
  const dataDir = path.resolve(process.env.LEAN_WORKBENCH_DATA_DIR)
  if (!fs.existsSync(dataDir)) {
    throw new Error(`Directory specified in LEAN_WORKBENCH_DATA_DIR="${dataDir}" does not exist.`)
  }
  return dataDir
}

export function getWorkspacesDir(): string {
  return path.join(getDataDir(), 'workspaces')
}

export function getUserRootDir(user: { id: string }): string {
  return path.join(getWorkspacesDir(), user.id)
}

function getUserHomeDir(user: { id: string }): string {
  return path.join(getWorkspacesDir(), user.id, 'homes')
}

/** Each project gives the user their own home directory */
export function getPerspectiveHomeDir(user: { id: string }, project: { id: string }) {
  return path.join(getUserHomeDir(user), project.id)
}

/** The given project's data directory.*/
export function getProjectDir(user: { id: string }, projectId: string): string {
  return path.join(getWorkspacesDir(), user.id, projectId)
}

/** The directory in which collab-server saves persistent data for the given project. */
export function getProjectCollabDir(user: { id: string }, projectId: string): string {
  return path.join(getUserRootDir(user), 'collab-server-data', projectId)
}

/** Root of the built publications served from the publish origin. */
export function getPublicationsDir(): string {
  return path.join(getDataDir(), 'publications')
}

/** The directory whose contents are served for the given publication. */
export function getPublicationDir(publicationId: string): string {
  return path.join(getPublicationsDir(), publicationId)
}

/** Root of the scratch directories that tracked commands build in.
 * On the data volume rather than /tmp so that builds do not copy their
 * output across filesystems when they place it. */
export function getTempBuildDir(): string {
  return path.join(getDataDir(), 'tmp-build')
}

export function getTemplatesDir(): string {
  return path.join(getDataDir(), 'templates')
}

export function getPackageSetsDir(): string {
  return path.join(getDataDir(), 'package-sets')
}

export function getDbDir(): string {
  return path.join(getDataDir(), 'db')
}

export function getElanDir(): string {
  return path.join(getDataDir(), 'elan')
}

export function getOpenVscodeServerDir(): string {
  return process.env.VSCODE_SERVER_DIR ?? '/app/vscode-server'
}

/** Scripts that the workbench runs, both on the host and inside sandboxes. */
export function getScriptsDir(): string {
  return path.join(getWorkbenchDir(), 'scripts')
}

export function getWorkbenchDir(): string {
  return '/app/workbench'
}

export function getCollabServerDir(): string {
  return path.join(getWorkbenchDir(), 'collab-server')
}

export function getNginxConfDir(): string {
  return process.env.NGINX_CONF_DIR ?? '/etc/nginx'
}

export function getNginxLogDir(): string {
  return process.env.NGINX_LOG_DIR ?? '/var/log/nginx'
}

export const VSC_SOCKET_BASE_DIR = '/tmp/vsc-sockets/'
/** Returns a socket path for a validated perspective ID */
export function vscSocketPath(perspectiveId: string) {
  return path.join(VSC_SOCKET_BASE_DIR, perspectiveId + '.sock')
}

export function bindReadOnly(file: string) {
  const segments = path
    .normalize(file)
    .split(path.sep)
    .filter(x => x !== '')
  segments.pop() // remove file, leaving only directories
  return [
    ...segments.flatMap((_seg, i) => {
      const dir = path.join(path.sep, ...segments.slice(0, i + 1))
      return ['--dir', dir]
    }),
    '--ro-bind',
    file,
    file,
  ]
}
