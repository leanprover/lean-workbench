import fs from 'node:fs/promises'
import path from 'node:path'

import { type BaseProject, bwrapProjectDir, errorStr } from '@leanprover/workbench-shared'
import {
  execFileAsync,
  existsAsync,
  getPackageSetsDir,
  getProjectDir,
  getUserRootDir,
  getWorkspacesDir,
} from '@leanprover/workbench-shared/node'

export class ProjectMountHandle implements AsyncDisposable {
  /** `bwrap` args to bind the project tree, passed to sandboxes that access the project. */
  readonly bindArgs
  /** `bwrap` args to bind the project tree read-only. */
  readonly readOnlyBindArgs
  /** Host overlayfs mount backing {@link bindArgs}, torn down on disposal;
   * absent when the project has no package sets. */
  private readonly overlay

  constructor(
    hostDir: string,
    sandboxDir: string,
    overlay?: { mergedDir: string; workDir: string },
    extraBindArgs: string[] = [],
  ) {
    this.bindArgs = ['--bind', hostDir, sandboxDir, ...extraBindArgs]
    this.readOnlyBindArgs = ['--ro-bind', hostDir, sandboxDir]
    this.overlay = overlay
  }

  async [Symbol.asyncDispose]() {
    if (!this.overlay) return
    const { mergedDir, workDir } = this.overlay
    try {
      await execFileAsync('umount', [mergedDir])
      const tasks = [
        fs.rm(workDir, { recursive: true, force: true }),
        fs.rm(mergedDir, { recursive: true, force: true }),
      ]
      await Promise.allSettled(tasks) // make sure all tasks complete
      await Promise.all(tasks) // but throw if any throw
    } catch (e) {
      console.error(`[ProjectMountHandle] failed to tear down overlay '${mergedDir}'`, e)
    }
  }
}

/** Allocate the filesystem resources necessary to bind the given project in `bwrap` sandboxes,
 * and compute the `bwrap` arguments to bind it.
 * - If the project depends on zero package sets,
 *   no resources are necessary (and disposal is a no-op).
 *   `bwrap` arguments `--bind` the project directory directly.
 * - Otherwise a new overlayfs is mounted on the host
 *   with the project directory as the writable upper layer
 *   and each package as a read-only lower layer.
 *  `bwrap` arguments bind the merged (overlayfs) directory.
 *   - Package contents are expected to live on the host
 *     at `<packageSetDir>/project/.lake/packages/<pkg>`,
 *     so that mounting `<packageSetDir>/project` at the project root
 *     merges into the correct location in the overlay.
 *
 * Note: since mountpoints cannot be removed from within the sandbox,
 * we prefer only mounting the project root directory
 * so that users can remove other directories (e.g. packages) freely. */
export async function buildProjectMount(
  owner: { id: string; name: string },
  project: BaseProject,
  packageSets: string[],
): Promise<ProjectMountHandle> {
  let userDir = getUserRootDir(owner)
  let projectDir = getProjectDir(owner, project.id)
  try {
    try {
      await fs.access(projectDir)
    } catch {
      // Temporary fallback until we introduce `/data` migrations to handle existing projects:
      // if the folder doesn't exist in `workspaces/<ownerId>/foo`, check `workspaces/<ownerName>/foo`.
      userDir = path.join(getWorkspacesDir(), owner.name)
      projectDir = path.join(getWorkspacesDir(), owner.name, project.id)
      await fs.access(projectDir)
    }
  } catch (err) {
    throw new Error(`Could not open project directory '${projectDir}': ${errorStr(err)}`)
  }

  const lowerDirs: string[] = []
  for (const packageSet of packageSets) {
    const pkgSetDir = path.join(getPackageSetsDir(), packageSet)
    if (!(await existsAsync(pkgSetDir))) {
      console.error(`[buildProjectMount] Package set ${packageSet} does not exist`)
    } else {
      const packagesFile = path.join(pkgSetDir, 'packages.txt')
      if (await existsAsync(packagesFile)) {
        // Fallback to previous directory structure for package sets
        let packages: string[]
        try {
          packages = (await fs.readFile(packagesFile, 'utf-8')).split('\n').filter(Boolean)
        } catch {
          console.error(`[buildProjectMount] Failed to read ${packagesFile}`)
          continue
        }
        for (const pkg of packages) lowerDirs.push(path.join(pkgSetDir, pkg))
      } else {
        lowerDirs.push(path.join(getPackageSetsDir(), packageSet, 'project'))
      }
    }
  }
  if (lowerDirs.length === 0 && project.readOnlyDeps) throw new Error(`Read-only project has no valid package sets`)

  const sandboxProjectDir = bwrapProjectDir(project.name)
  if (lowerDirs.length === 0) return new ProjectMountHandle(projectDir, sandboxProjectDir)

  // The overlayfs work directory must, per overlayfs requirements,
  // be on the same filesystem as the project directory.
  // It should also not be a subdirectory of the project directory
  // in order to prevent access from the sandbox.
  const workDir = path.join(userDir, 'overlay-work', project.id)
  const mergedDir = path.join(userDir, 'overlay-merged', project.id)
  await Promise.all([fs.mkdir(mergedDir, { recursive: true }), fs.mkdir(workDir, { recursive: true })])
  // the userxattr option ensures overlayfs stores its metadata under the same namespace
  // regardless of whether or not the host sees the container's root user as admin
  const options = `lowerdir=${lowerDirs.join(':')},upperdir=${projectDir},workdir=${workDir},userxattr`
  await execFileAsync('mount', ['--types', 'overlay', 'overlay', '--options', options, mergedDir])

  // The read-only status of dependencies is enforced with mounts
  const readOnlyBindArgs = (...file: string[]) =>
    project.readOnlyDeps ? ['--ro-bind', path.join(mergedDir, ...file), path.join(sandboxProjectDir, ...file)] : []
  const extraBindArgs = [
    readOnlyBindArgs('lean-toolchain'),
    readOnlyBindArgs('lake-manifest.json'),
    readOnlyBindArgs('.lake', 'packages'),
  ].flat()
  const handle = new ProjectMountHandle(mergedDir, sandboxProjectDir, { mergedDir, workDir }, extraBindArgs)

  try {
    // overlayfs silently falls back to a read-only mount if it can't set up its work directory
    // (e.g. when `workDir`'s filesystem doesn't support being an overlayfs upper layer).
    await fs.access(mergedDir, fs.constants.W_OK)

    // Setting overlay files read-only communicates their status to the user
    // Resetting file metadata breaks sharing, so we don't want to do this for the `.lake/package` directory
    if (project.readOnlyDeps) {
      const chmod = async (file: string) => {
        const stat = await fs.lstat(path.join(mergedDir, file)).catch(() => undefined)
        if (stat?.isFile()) {
          await fs.chmod(path.join(mergedDir, file), 0o400)
        }
      }

      await chmod('lean-toolchain')
      await chmod('lake-manifest.json')
      // Lakefiles don't *need* to be bind-mounted, but read-only permissions are a good signal
      await chmod('lakefile.toml')
      await chmod('lakefile.lean')
    }
  } catch (err) {
    await handle[Symbol.asyncDispose]()
    throw new Error(`Overlayfs at '${mergedDir}' is not writable. Inspect the Linux kernel log.\n${errorStr(err)}`)
  }
  return handle
}
