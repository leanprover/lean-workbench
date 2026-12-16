import type { StdioOptions } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'

import { getWorkbenchDir } from './directories.ts'

/* Bubblewrapping operations should almost certainly, long term, be the purview of the shard
 * manager, but in the short term, publication infrastructure also needs it.
 */

/** The file descriptor holding the user namespace that we use for sandboxes. */
export const SANDBOX_USERNS_FD = 9
/** User namespace that sandboxes run in.
Created by `start.sh` and bind-mounted to this filesystem path. */
export const SANDBOX_USERNS = '/run/workbench-userns'

/** Arguments that we pass to every sandbox before any other arguments.
The sandbox call begins with `setpriv` */
export const SETPRIV_BWRAP_ARGS =
  /* prettier-ignore */ [
    '--reset-env', '--clear-groups', // Arguments to setpriv
    'bwrap',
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
    // Whereas --unshare-user creates a new user namespace,
    // --userns reuses an existing user namespace that is passed by file descriptor
    '--userns', String(SANDBOX_USERNS_FD),
    // This inner UID/GID must match workbench-data/group, workbench-data/passwd,
    // and the user namespace user/group id maps created in start.sh
    // The number `1000` is chosen because it's the usual UID/GID of the first regular user in a Linux system.
    '--uid', '1000',
    '--gid', '1000',
    '--cap-drop', 'ALL',
    '--unshare-pid',
    '--unshare-uts',
    '--hostname', 'workbench',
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

/** The user id of sandboxed processes *outside* of the sandbox's user namespace. Chosen arbitrarily to be unusual and likely unused. */
export const USER_UID = 61347
/** The group id of sandboxed processes *outside* of the sandbox's user namespace. Chosen arbitrarily to be unusual and likely unused. */
export const USER_GID = 61347

/** The file handle for the sandboxing user namespace, created in `start.sh` by calling `unshare`,
that contains a user/group id mapping UID/GID 1000 inside the sandbox to the container's 61347/61347.
The file handle is created the first time `bwrapStdio` is invoked and subsequently stays open. */
let sandboxUsernsFile: undefined | Promise<fs.FileHandle>

/** All Node calls that start a sandboxed process must receive a `stdio` argument provided as the result of a call to `bwrapStdio`.

Bwrap only supports passing an existing user namespace by way of a file descriptor;
this function attaches the user namespace we use for sandboxing to file descriptor {@link SANDBOX_USERNS_FD}. */
export async function bwrapStdio(stdio: Exclude<StdioOptions, string> = ['inherit', 'inherit', 'inherit']) {
  sandboxUsernsFile ??= fs.open(SANDBOX_USERNS, 'r')
  const extended = [...stdio]
  if (extended.length > SANDBOX_USERNS_FD) throw new Error('bwrapStdio: too many file descriptors')
  while (extended.length < SANDBOX_USERNS_FD) extended.push('ignore')
  extended[SANDBOX_USERNS_FD] = (await sandboxUsernsFile).fd
  return extended
}

/** Recursively give a directory and subdirectories to the unprivileged workbench user.
Precondition: no untrusted process is concurrently writing to this tree. */
export async function chownTree(root: string) {
  await fs.lchown(root, USER_UID, USER_GID)
  if ((await fs.lstat(root)).isSymbolicLink()) return

  // Walk by hand, `fs.readdir` with recursive: true follows symlinks, which we do not want
  const worklist = [root]
  while (worklist.length > 0) {
    for (const file of await fs.readdir(worklist.pop()!, { withFileTypes: true })) {
      const filePath = path.join(file.parentPath, file.name)
      await fs.lchown(filePath, USER_UID, USER_GID)
      if (file.isDirectory()) worklist.push(filePath)
    }
  }
}
