import fs from 'node:fs/promises'
import path from 'node:path'

import type { BaseProject, BaseUser } from '@leanprover/workbench-shared'
import { chownTree, existsAsync, getPerspectiveHomeDir } from '@leanprover/workbench-shared/node'

/** Create a VSCode machine settings file if one doesn't exist. */
async function ensureMachineSettings(serverDataDir: string): Promise<void> {
  const machineSettingsDir = path.join(serverDataDir, 'Machine')
  const machineSettingsFile = path.join(machineSettingsDir, 'settings.json')
  try {
    await fs.access(machineSettingsFile)
  } catch {
    await fs.mkdir(machineSettingsDir, { recursive: true })
    await fs.writeFile(
      machineSettingsFile,
      JSON.stringify(
        {
          // Start with a blank tab
          'workbench.startupEditor': 'none',
          // Crucial for collaborative editing.
          // All users share a writable mount of the project.
          // When two users try to save to disk around the same time
          // (manually, or because they have auto-save on), a race occurs.
          // U0 saves and updates the on-disk mtime.
          // U1 attempts to save, but VSCode detects that the mtime is after U1's last save,
          // and produces an error message.
          // This setting instructs VSCode to ignore the mtime and just write.
          // There is an integrity issue:
          // if U3 uses non-collaborative tooling (e.g. a CLI tool on the terminal) to change the file in the meantime,
          // those edits will be lost.
          // FIXME: inform users about this risk, and attempt detection in collab-server.
          'files.saveConflictResolution': 'overwriteFileOnDisk',
          // Auto-save on every keystroke interferes with collaborative editing state.
          'files.autoSave': 'off',
          // We run code-server with --disable-proxy, so accessing forwarded ports just 403s
          'remote.autoForwardPorts': false,
          // Ignore Lake cache directory in project folders
          'files.exclude': { '.cache': true },
          'files.watcherExclude': { '.cache/**': true },
          'files.readonlyFromPermissions': true,
        },
        null,
        2,
      ) + '\n',
    )
  }
}

async function ensureUserSettings(serverDataDir: string): Promise<void> {
  const userSettingsDir = path.join(serverDataDir, 'User')
  const userSettingsFile = path.join(userSettingsDir, 'settings.json')
  try {
    await fs.access(userSettingsDir)
  } catch {
    await fs.mkdir(userSettingsDir, { recursive: true })
    await fs.writeFile(
      userSettingsFile,
      JSON.stringify(
        {
          // Disable telemetry for vscode and well-behaved extensions
          'telemetry.telemetryLevel': 'off',
          'workbench.enableExperiments': false,
          // Don't show vscode "what's new" content or release notes
          'update.mode': 'none',
          'update.showReleaseNotes': false,
          // Hide the secondary sidebar (copilot chat) by default
          'workbench.secondarySideBar.defaultVisibility': 'hidden',
          // Don't show Copilot icon or create copilot log files
          'chat.disableAIFeatures': true,
        },
        null,
        2,
      ) + '\n',
    )
  }
}

/** Create a persistent home directory for the given user,
 * seeding a global Git identity from their profile when available. */
export async function provisionUserHome(user: BaseUser, homeDir: string): Promise<void> {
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

  const vscUserDataDir = path.join(homeDir, '.local', 'share', 'code-server')
  await ensureMachineSettings(vscUserDataDir)
  await ensureUserSettings(vscUserDataDir)
  await chownTree(homeDir)
}

export async function ensureUserHomeDir(user: BaseUser, project: BaseProject) {
  const homeDir = getPerspectiveHomeDir(user, project)
  // TODO: this should really use some kind of actual locking mechanism.
  // At present, two callers could race trying to provision the same home directory.
  if (!(await existsAsync(homeDir))) {
    console.log(`User home directory ${homeDir} does not exist, provisioning`)
    await fs.mkdir(path.dirname(homeDir), { recursive: true })
    const tmpDir = await fs.mkdtemp(homeDir)
    await provisionUserHome(user, tmpDir)
    await fs.rename(tmpDir, homeDir)
  }
  return homeDir
}
