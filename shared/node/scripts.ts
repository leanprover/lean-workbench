import { execFileSync, type IOType, type StdioOptions } from 'node:child_process'
import fs from 'node:fs/promises'

import type z from 'zod'

import { USER_GID, USER_UID } from './bwrap.ts'

interface ScriptExeOptions {
  cwd?: string
  /** Child stdio configuration.
  If omitted, this will default to 'inherit', forwarding standard out/err to the calling script's output.

  To recover something close to the usual Node default for `execFileSync`, use `stdio: 'capture'`,
  which will turn into `['pipe', 'pipe', 'inherit']`.
  (The exact behavior of node's `execFileSync` when no `stdio` is specified is to pipe everything and print out `stderr` after the process completes.) */
  stdio?: StdioOptions | 'capture'
}

/** For scripting, a simplified "run command, capture output" mechanism. */
export function exe(
  file: string,
  args: readonly string[],
  options: ScriptExeOptions & { stdio: 'pipe' | 'capture' | [IOType, 'pipe', IOType] },
): string
/** For scripting, a simplified "run command" mechanism (pass `stdio: 'capture'` to capture output and return a string). */
export function exe(file: string, args: readonly string[], options?: ScriptExeOptions): void
export function exe(file: string, args: readonly string[], options?: ScriptExeOptions): void | string {
  const cwd = options?.cwd ?? process.cwd()
  if (process.env['VERBOSE']) {
    console.log(`% ${file} ${args.map(arg => JSON.stringify(arg)).join(' ')}`)
  }
  return execFileSync(file, args, {
    stdio: options?.stdio === 'capture' ? ['pipe', 'pipe', 'inherit'] : (options?.stdio ?? 'inherit'),
    encoding: 'utf-8',
    cwd,
    maxBuffer: 100_000_000,
  })
}

/**
 * readFile + JSON.parse + zod.safeParse variant that won't throw an error
 */
export async function readJson<T>(
  file: string,
  zod: z.ZodType<T>,
): Promise<z.ZodSafeParseResult<T> | { success: false; error: unknown }> {
  try {
    const data = await fs.readFile(file, { encoding: 'utf-8', flag: fs.constants.O_NOFOLLOW })
    return zod.safeParse(JSON.parse(data))
  } catch (error) {
    return { success: false, error }
  }
}

/**
 * Expected type of the exported `steps` array in typescript scripts
 */
export type SCRIPT_STEPS = { title?: string; go: () => void | Promise<void> }[]

/**
 * Throws an error if the path doesn't exist, or exists but is not a normal file
 */
export async function assertRealFile(path: string, msg?: string) {
  const stat = await fs.lstat(path).catch(() => undefined)
  if (!stat?.isFile()) {
    throw new Error(msg ?? `'${path}' is not a normal file`)
  }
}

/**
 * Throws an error if the path doesn't exist, or exists but is not a normal directory
 */
export async function assertRealDir(path: string, msg?: string) {
  const stat = await fs.lstat(path).catch(() => undefined)
  if (!stat?.isDirectory()) {
    throw new Error(msg ?? `'${path}' is not a directory`)
  }
}

/** Make a directory and chown to USER_UID:USER_GID. */
export async function mkUserDir(path: string) {
  await fs.mkdir(path)
  await fs.chown(path, USER_UID, USER_GID)
}
