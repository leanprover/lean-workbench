import fs from 'node:fs/promises'
import path from 'node:path'

import { getWorkbenchDir } from './directories.ts'

/* Bubblewrapping operations should almost certainly, long term, be the purview of the shard
 * manager, but in the short term, publication infrastructure also needs it.
 */

/** Arguments that we pass to every bubblewrap sandbox before any other arguments. */
export const BWRAP_ARGS =
  /* prettier-ignore */ [
    '--ro-bind', '/usr', '/usr',
    '--ro-bind', '/lib', '/lib',
    '--ro-bind-try', '/lib64', '/lib64',
    '--ro-bind', '/bin', '/bin',
    '--ro-bind', '/etc', '/etc',
    '--ro-bind', path.join(getWorkbenchDir(),'workbench-data', 'passwd'), '/etc/passwd',
    '--ro-bind', path.join(getWorkbenchDir(),'workbench-data', 'group'), '/etc/group',
    '--dir', '/home',
    '--dir', '/workspace',
    // TeX format files
    '--ro-bind', '/var/lib/texmf', '/var/lib/texmf',
    '--proc', '/proc',
    '--dev', '/dev',
    '--perms', '1777', '--tmpfs', '/tmp',
    '--unshare-pid',
    '--unshare-uts', '--hostname', 'workbench',
    '--unshare-cgroup',
    '--unshare-ipc',
    // TODO(security): unshare-net but allow outgoing inet connections for VSC bwraps.
    // https://github.com/containers/bubblewrap/issues/504
    // https://github.com/rootless-containers/slirp4netns
    '--die-with-parent',
    '--new-session',
    '--clearenv',
    // Override the locale with one that is always present
    '--setenv', 'LC_ALL', 'C.UTF-8',
  ]

/** Where bwrap mounts the given user's home directory. */
export function bwrapHomeDir(userName: string) {
  return `/home/${userName}/`
}

export const USER_UID = 61347
export const USER_GID = 61347

/** Intermediate call in bwrap that drops root privileges */
export const SETPRIV_ARGS =
  /* prettier-ignore */ [
  'setpriv',
  '--reuid', String(USER_UID),
  '--regid', String(USER_GID),
  '--clear-groups',
  '--bounding-set=-all',
  '--inh-caps=-all',
]

/** Recursively give a directory and subdirectories to the unprivileged workbench user.
Must not be run on a tree that untrusted processes can be writing to. */
export async function chownTree(root: string) {
  if ((await fs.lstat(root)).isSymbolicLink()) return
  await fs.lchown(root, USER_UID, USER_GID)
  for (const file of await fs.readdir(root, { recursive: true, withFileTypes: true })) {
    if (file.isSymbolicLink()) continue
    await fs.lchown(path.join(file.parentPath, file.name), USER_UID, USER_GID)
  }
}
