import fs from 'node:fs/promises'
import path from 'node:path'

import type { BaseProject, BaseUser } from '@leanprover/workbench-shared'
import { chownTree, existsAsync, getPerspectiveHomeDir } from '@leanprover/workbench-shared/node'

/** Create a persistent home directory for the given user,
 * seeding a global Git identity from their profile when available. */
export async function provisionUserHome(user: BaseUser, project: BaseProject): Promise<void> {
  const homeDir = getPerspectiveHomeDir(user, project)
  await fs.mkdir(homeDir, { recursive: true })

  // Git reads `$HOME/.config/git/config` as the global config.
  const name = user.displayName?.trim() || user.name
  const email = user.email.trim()
  const userBlock = ['[user]']
  if (name) userBlock.push(`\tname = ${name}`)
  if (email) userBlock.push(`\temail = ${email}`)
  if (userBlock.length === 1) return

  const gitConfigDir = path.join(homeDir, '.config', 'git')
  await fs.mkdir(gitConfigDir, { recursive: true })
  await fs.writeFile(path.join(gitConfigDir, 'config'), userBlock.join('\n') + '\n')
  await chownTree(homeDir)
}

export async function ensureUserHomeDir(user: BaseUser, project: BaseProject) {
  const homeDir = getPerspectiveHomeDir(user, project)
  // TODO: this should really use some kind of actual locking mechanism
  if (!(await existsAsync(homeDir))) {
    console.log(`User home directory ${homeDir} does not exist, provisioning`)
    await provisionUserHome(user, project)
  }
  return homeDir
}
