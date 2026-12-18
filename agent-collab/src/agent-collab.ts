/*
usage: node agent-collab.mjs COMMAND [ARGS]

`npm run dist` bundles this into `workbench-data/skills/workbench-collab/scripts/agent-collab.mjs`;
`node agent-collab/src/agent-collab.ts` runs it unbundled.

Reads and edits the files of a Lean Workbench project from inside its VS Code sandbox.
Files that are open for collaborative editing are read and edited through collab-server,
so that edits show up live and nobody's unsaved changes are lost;
all other files are read and written on disk.
The workbench-collab agent skill describes how agents should use it.

  status FILE...                         print "tracked|not-tracked|not-synced<TAB>FILE" for each file
  read FILE                              print the file's current text
  edit FILE [--dry-run] [--file INPUT]   apply search/replace blocks, or {"edits": [{"old", "new"}]} JSON
  write FILE [--dry-run] [--file INPUT]  create or replace the whole file
  sync FILE                              write a tracked file's text to disk, as saving it in an editor does
  presence start|stop|status|clear|collapse

Relative FILEs are resolved against the project root, `--file` against the current directory.
Edits and new text are read from standard input unless `--file` is given.
Exit codes: 0 ok, 1 error, 2 usage error or malformed input.

Environment:
  WB_COLLAB_NAME                    name shown on the cursor (default: Agent); without it,
                                    a running presence keeps the name it has
  WB_COLLAB_PRESENCE_IDLE_MIN       minutes without activity before the presence goes offline (default: 30)
  WB_COLLAB_HIGHLIGHT_SEC           seconds an edit stays highlighted before only the cursor remains (default: 20)
  WB_COLLAB_TEST_OPEN_DURING_WRITE  if 1, disk writes first create the file's collaborative document,
                                    as an editor opening it would (tests only: such documents are permanent)
*/

import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { buffer } from 'node:stream/consumers'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider'
import { COLLAB_TRPC_ROUTE, type CollabRouter, YTEXT_KEY } from '@leanprover/workbench-collab-server'
import {
  BWRAP_COLLAB_SOCK_PATH,
  BWRAP_METADATA_PATH,
  bwrapProjectDir,
  type WorkspaceMetadata,
  zWorkspaceMetadata,
} from '@leanprover/workbench-shared'
import {
  createTRPCClient,
  createWSClient,
  type TRPCClient,
  TRPCClientError,
  type TRPCWebSocketClient,
  wsLink,
} from '@trpc/client'
import { minimatch } from 'minimatch'
import WebSocket from 'ws'
import * as Y from 'yjs'
import z from 'zod'

// Must match `vscode-workbench/src/util.ts`.
const AWARENESS_DOC_NAME = '<awareness>'
const AWARENESS_USER_KEY = 'user'
const AWARENESS_SELECTION_KEY = 'selection'
const AWARENESS_CURSOR_COLORS = ['#5790FC', '#F89C20', '#E42536', '#964A8B', '#9C9CA1', '#7A21DD']

const TIMEOUT_MS = 10_000
/** Our name, if given. Commands run in fresh shells, so it may be missing even when we are online with one. */
const NAME = process.env['WB_COLLAB_NAME'] || undefined
const IDLE_MS = Number(process.env['WB_COLLAB_PRESENCE_IDLE_MIN'] || 30) * 60_000
const HIGHLIGHT_MS = Number(process.env['WB_COLLAB_HIGHLIGHT_SEC'] || 20) * 1_000
const STATE_DIR = path.join(os.tmpdir(), `agent-collab-${os.userInfo().uid}`)
// One presence per sandbox user, whatever its name, so that a command run without the name still finds it.
const PRESENCE_SOCK = path.join(STATE_DIR, 'presence.sock')
const PRESENCE_LOG = path.join(STATE_DIR, 'presence.log')

/** Bad arguments or malformed input. Nothing was changed. */
class UsageError extends Error {}

function report(file: string, msg: string) {
  process.stderr.write(`agent-collab: ${file}: ${msg}\n`)
}

async function print(text: string) {
  // Exiting before the write completes would truncate output to a pipe.
  await new Promise<void>((resolve, reject) => process.stdout.write(text, e => (e ? reject(e) : resolve())))
}

// --- Files ---

interface Target {
  /** The path as given on the command line. */
  arg: string
  abs: string
  /** The name of the file's collaborative document. */
  docName: string
  /** Whether the file can be open for collaborative editing at all. */
  synced: boolean
}

async function readMetadata(): Promise<WorkspaceMetadata> {
  try {
    return zWorkspaceMetadata.parse(JSON.parse(await fs.readFile(BWRAP_METADATA_PATH, 'utf8')))
  } catch (e) {
    throw new Error(`not in a Lean Workbench project: cannot read ${BWRAP_METADATA_PATH}: ${String(e)}`)
  }
}

function target(mdata: WorkspaceMetadata, arg: string): Target {
  const root = bwrapProjectDir(mdata.project.name)
  const abs = path.resolve(root, arg)
  // As in `shouldSyncPath` in `vscode-workbench/src/util.ts`.
  const matches = (pattern: string) => minimatch(abs, pattern, { dot: true })
  const synced = mdata.syncPatterns.some(matches) && !(mdata.excludeSyncPatterns ?? []).some(matches)
  // The extension names documents with `vscode.workspace.asRelativePath`, i.e. relative to the project root.
  return { arg, abs, docName: path.relative(root, abs), synced }
}

/** `bytes` as a string, refusing anything but UTF-8 text. */
function decodeText(bytes: Uint8Array, what: string): string {
  try {
    if (bytes.includes(0)) throw new Error()
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    throw new Error(`${what} is not UTF-8 text`)
  }
}

/** The file's text, or `undefined` if it does not exist. */
async function readDisk(t: Target): Promise<string | undefined> {
  let bytes: Buffer
  try {
    // Reading a FIFO or a device could block or never end.
    if (!(await fs.stat(t.abs)).isFile()) throw new Error(`${t.arg} is not a regular file`)
    bytes = await fs.readFile(t.abs)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw e
  }
  return decodeText(bytes, t.arg)
}

async function writeDisk(t: Target, text: string) {
  await fs.mkdir(path.dirname(t.abs), { recursive: true })
  await fs.writeFile(t.abs, text)
}

// --- Edits ---

interface Edit {
  old: string
  new: string
}

/** A range of text, in UTF-16 code units. */
interface Region {
  start: number
  end: number
}

const MARKERS = { search: '<<<<<<< SEARCH', divider: '=======', replace: '>>>>>>> REPLACE' }
// JSON escapes can express what UTF-8 input cannot: NUL and unpaired surrogates.
const zText = z
  .string()
  .refine(s => s.isWellFormed() && !s.includes('\0'), 'must be text, without NUL or unpaired surrogates')
const zEdits = z.object({ edits: z.array(z.object({ old: zText, new: zText })).min(1) })

function parseEdits(input: string): Edit[] {
  if (input.trimStart().startsWith('{')) {
    let json: unknown
    try {
      json = JSON.parse(input)
    } catch (e) {
      throw new UsageError(`malformed JSON input: ${String(e)}`)
    }
    const result = zEdits.safeParse(json)
    if (!result.success) throw new UsageError(`malformed JSON input: ${z.prettifyError(result.error)}`)
    return result.data.edits
  }

  const lines = input.split('\n')
  if (lines.at(-1) === '') lines.pop()
  const edits: Edit[] = []
  /** The sides of the block being read: search lines, then replace lines. */
  let sides: string[][] | undefined
  for (const [i, line] of lines.entries()) {
    // Trailing whitespace on a marker line, a CR included, is a slip, not text.
    const marker = line.trimEnd()
    const isMarker = Object.values(MARKERS).includes(marker)
    if (!sides) {
      if (marker === MARKERS.search) sides = [[]]
      else if (marker !== '') throw new UsageError(`input line ${i + 1}: expected ${MARKERS.search}`)
    } else if (marker === MARKERS.divider && sides.length === 1) {
      sides.push([])
    } else if (marker === MARKERS.replace && sides.length === 2) {
      edits.push({ old: sides[0]!.join('\n'), new: sides[1]!.join('\n') })
      sides = undefined
    } else if (isMarker) {
      throw new UsageError(
        `input line ${i + 1}: unexpected ${marker} (text that contains a marker line needs JSON input)`,
      )
    } else {
      sides.at(-1)!.push(line)
    }
  }
  if (sides) throw new UsageError(`input ended inside a block, before its ${sides.length === 1 ? 'divider' : 'end'}`)
  if (edits.length === 0) throw new UsageError('no edit blocks in input')
  return edits
}

/** Applies `edits` in order, each to the text the previous ones left.
 * The region is where the last edit changed the text; `lines` are where each edit matched, 1-based. */
function applyEdits(file: string, text: string, edits: Edit[]): { text: string; region: Region; lines: number[] } {
  let region: Region = { start: 0, end: 0 }
  const lines: number[] = []
  for (const [i, edit] of edits.entries()) {
    const at = text.indexOf(edit.old)
    const block = edits.length > 1 ? `block ${i + 1}` : 'the block'
    if (at === -1) throw new Error(`${file}: ${block}: search text not found${notFoundHint(text, edit.old)}`)
    if (text.indexOf(edit.old, at + 1) > at)
      throw new Error(`${file}: ${block}: search text occurs more than once; include more lines to make it unique`)
    lines.push(position(text, at).line + 1)
    text = text.slice(0, at) + edit.new + text.slice(at + edit.old.length)
    const [prefix, suffix] = commonEnds(edit.old, edit.new)
    region = { start: at + prefix, end: at + edit.new.length - suffix }
  }
  return { text, region, lines }
}

const matchedAt = (lines: number[]) =>
  lines.length === 1 ? `the block matches at line ${lines[0]}` : `blocks match at lines ${lines.join(', ')}`

function notFoundHint(text: string, search: string): string {
  const first = search.split('\n').find(l => l.trim() !== '')
  if (first === undefined) return ''
  const lines = text.split('\n').flatMap((l, i) => (l === first ? [i + 1] : []))
  if (lines.length === 0) return ' (its first line does not occur either)'
  return ` (its first line occurs at line${lines.length > 1 ? 's' : ''} ${lines.slice(0, 5).join(', ')})`
}

/** Lengths of the common prefix and suffix of `a` and `b`, not overlapping and not splitting surrogate pairs.
 * (Yjs replaces the halves of a split surrogate pair with U+FFFD.) */
function commonEnds(a: string, b: string): [number, number] {
  const max = Math.min(a.length, b.length)
  let prefix = 0
  while (prefix < max && a[prefix] === b[prefix]) prefix++
  let suffix = 0
  while (suffix < max - prefix && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix++
  const isHigh = (c: number) => c >= 0xd800 && c <= 0xdbff
  const isLow = (c: number) => c >= 0xdc00 && c <= 0xdfff
  if (prefix > 0 && isHigh(a.charCodeAt(prefix - 1))) prefix--
  if (suffix > 0 && isLow(a.charCodeAt(a.length - suffix))) suffix--
  return [prefix, suffix]
}

/** Replacement of `del` code units at `at`. */
interface Splice {
  at: number
  del: number
  ins: string
}

/** Beyond this many line pairs, differing lines are replaced as one run. */
const MAX_DIFF_CELLS = 4_000_000

/** Splices, in increasing order of position, that turn `a` into `b`:
 * a line diff, with each run of changed lines narrowed to the characters that differ.
 * Small splices, unlike one replacement of everything, leave concurrent typing elsewhere intact. */
function diff(a: string, b: string): Splice[] {
  const la = a.split(/(?<=\n)/)
  const lb = b.split(/(?<=\n)/)
  let lo = 0
  while (lo < la.length && lo < lb.length && la[lo] === lb[lo]) lo++
  let hi = 0
  while (hi < la.length - lo && hi < lb.length - lo && la[la.length - 1 - hi] === lb[lb.length - 1 - hi]) hi++
  const n = la.length - lo - hi
  const m = lb.length - lo - hi

  // Pairs of matching lines, in order, ending with a sentinel past the ends.
  const matches: [number, number][] = []
  for (let i = 0; i < lo; i++) matches.push([i, i])
  if (n * m <= MAX_DIFF_CELLS) {
    // lcs(i, j): length of the longest common subsequence of the middle lines from i and j on.
    const table = new Uint32Array((n + 1) * (m + 1))
    const lcs = (i: number, j: number) => table[i * (m + 1) + j]!
    for (let i = n - 1; i >= 0; i--)
      for (let j = m - 1; j >= 0; j--)
        table[i * (m + 1) + j] =
          la[lo + i] === lb[lo + j] ? lcs(i + 1, j + 1) + 1 : Math.max(lcs(i + 1, j), lcs(i, j + 1))
    for (let i = 0, j = 0; i < n && j < m;) {
      if (la[lo + i] === lb[lo + j]) matches.push([lo + i++, lo + j++])
      else if (lcs(i + 1, j) >= lcs(i, j + 1)) i++
      else j++
    }
  }
  for (let k = hi; k > 0; k--) matches.push([la.length - k, lb.length - k])
  matches.push([la.length, lb.length])

  const splices: Splice[] = []
  let [i, j, at] = [0, 0, 0]
  for (const [mi, mj] of matches) {
    const old = la.slice(i, mi).join('')
    const neu = lb.slice(j, mj).join('')
    if (old !== neu) {
      const [prefix, suffix] = commonEnds(old, neu)
      splices.push({ at: at + prefix, del: old.length - prefix - suffix, ins: neu.slice(prefix, neu.length - suffix) })
    }
    at += old.length + (la[mi]?.length ?? 0)
    ;[i, j] = [mi + 1, mj + 1]
  }
  return splices
}

/** The region from the first to the last splice, in the text after them. */
function splicedRegion(splices: Splice[]): Region {
  let delta = 0
  let region: Region | undefined
  for (const s of splices) {
    const start = s.at + delta
    region = { start: region?.start ?? start, end: start + s.ins.length }
    delta += s.ins.length - s.del
  }
  return region ?? { start: 0, end: 0 }
}

/** VS Code's 0-based line and UTF-16 character of `offset` in `text`. */
function position(text: string, offset: number) {
  let [line, lineStart] = [0, 0]
  for (const m of text.slice(0, offset).matchAll(/\r\n?|\n/g)) {
    line++
    lineStart = m.index + m[0].length
  }
  return { line, character: offset - lineStart }
}

// --- collab-server ---

let collabSock: HocuspocusProviderWebsocket | undefined
let trpcWs: TRPCWebSocketClient | undefined
let trpcClient: TRPCClient<CollabRouter> | undefined

async function checkSocket() {
  try {
    await fs.stat(BWRAP_COLLAB_SOCK_PATH)
  } catch {
    throw new Error(`collab-server is not available: ${BWRAP_COLLAB_SOCK_PATH} does not exist`)
  }
}

async function collab(): Promise<HocuspocusProviderWebsocket> {
  if (!collabSock) {
    await checkSocket()
    collabSock = new HocuspocusProviderWebsocket({
      url: `ws+unix:${BWRAP_COLLAB_SOCK_PATH}:/`,
      WebSocketPolyfill: WebSocket,
    })
  }
  return collabSock
}

async function trpc(): Promise<TRPCClient<CollabRouter>> {
  if (!trpcClient) {
    await checkSocket()
    trpcWs = createWSClient({
      url: `ws+unix:${BWRAP_COLLAB_SOCK_PATH}:${COLLAB_TRPC_ROUTE}`,
      WebSocket: WebSocket as unknown as typeof globalThis.WebSocket,
    })
    trpcClient = createTRPCClient<CollabRouter>({ links: [wsLink({ client: trpcWs })] })
  }
  return trpcClient
}

/** Resolves once `done()` holds, checking it now and on each `event`. */
function until(provider: HocuspocusProvider, event: string, done: () => boolean, what: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const check = () => {
      if (!done()) return
      clearTimeout(timer)
      provider.off(event, check)
      resolve()
    }
    const timer = setTimeout(() => {
      provider.off(event, check)
      reject(new Error(`collab-server did not respond while ${what}`))
    }, TIMEOUT_MS)
    provider.on(event, check)
    check()
  })
}

async function attach(docName: string, awareness?: null): Promise<HocuspocusProvider> {
  const provider = new HocuspocusProvider({ websocketProvider: await collab(), name: docName, awareness })
  provider.attach()
  await until(provider, 'synced', () => provider.isSynced, `loading ${docName}`)
  return provider
}

const content = (provider: HocuspocusProvider) => provider.document.getText(YTEXT_KEY)

/** The provider of the file's collaborative document, if it has one; otherwise why not.
 * Never creates a document. */
async function locate(t: Target): Promise<HocuspocusProvider | 'not-tracked' | 'not-synced'> {
  if (!t.synced) return 'not-synced'
  // Asked rather than found out by attaching: attaching to a document that does not exist loads an empty one,
  // which an editor opening the file meanwhile would be handed instead of the file's text.
  let exists: boolean
  try {
    exists = await (
      await trpc()
    ).documentExists.query({ docName: t.docName }, { signal: AbortSignal.timeout(TIMEOUT_MS) })
  } catch (e) {
    if (e instanceof TRPCClientError && (e as TRPCClientError<CollabRouter>).data?.code === 'NOT_FOUND')
      throw new Error('collab-server is too old for this agent-collab: it has no documentExists query')
    throw new Error(`collab-server did not say whether ${t.arg} is tracked: ${String(e)}`)
  }
  return exists ? attach(t.docName, null) : 'not-tracked'
}

/** Changes the document's text to `text`, as a few small edits, and waits for the server to have them. */
async function commit(provider: HocuspocusProvider, text: string): Promise<Region> {
  const ytext = content(provider)
  const old = ytext.toString()
  const splices = diff(old, text)
  // Wrong splices would corrupt everyone's copy, so check them first.
  if (splices.reduceRight((s, { at, del, ins }) => s.slice(0, at) + ins + s.slice(at + del), old) !== text)
    throw new Error('internal error: the computed edit does not produce the new text; nothing was changed')
  provider.document.transact(() => {
    for (const s of splices.toReversed()) {
      if (s.del) ytext.delete(s.at, s.del)
      if (s.ins) ytext.insert(s.at, s.ins)
    }
  })
  try {
    await until(provider, 'unsyncedChanges', () => !provider.hasUnsyncedChanges, 'saving the edit')
  } catch {
    throw new Error(
      'the edit was sent but not acknowledged, so it may or may not have been applied: `read` the file before retrying',
    )
  }
  return splicedRegion(splices)
}

/** Puts our cursor on `region` of the file, starting the presence that keeps it there if none is running.
 * The edit is done by now, so failing to show the cursor only warns. */
async function showCursor(t: Target, provider: HocuspocusProvider, region: Region) {
  try {
    const ytext = content(provider)
    const selection: PresenceRequest = {
      type: 'select',
      docName: t.docName,
      filePath: t.abs,
      // Anchored to the text itself, so the presence can follow it through others' edits.
      anchor: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(ytext, region.start, 0)),
      active: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(ytext, region.end, -1)),
    }
    if (await askPresence(selection)) return
    report((await startPresence()).name, 'online now, keeping the cursor on this edit; run `presence stop` when done')
    if (!(await askPresence(selection))) throw new Error('the presence did not answer')
  } catch (e) {
    report(t.arg, `edited, but could not show the cursor: ${String(e)}`)
  }
}

async function joinAwareness(name: string): Promise<HocuspocusProvider> {
  const provider = await attach(AWARENESS_DOC_NAME)
  // Pick the color least used by others, as the extension does.
  const awareness = provider.awareness!
  const used = [...awareness.getStates()]
    .filter(([id]) => id !== awareness.clientID)
    .map(([, state]) => (state[AWARENESS_USER_KEY] as { color?: string } | undefined)?.color)
  const uses = (color: string) => used.filter(c => c === color).length
  const color = AWARENESS_CURSOR_COLORS.reduce((best, c) => (uses(c) < uses(best) ? c : best))
  provider.setAwarenessField(AWARENESS_USER_KEY, { name, image: null, color })
  return provider
}

/** Writes a file that is not tracked to disk. */
async function writeUntracked(t: Target, old: string | undefined, text: string) {
  if (text === old) {
    report(t.arg, 'unchanged')
    return
  }
  if (process.env['WB_COLLAB_TEST_OPEN_DURING_WRITE'] === '1')
    await (await trpc()).openDocument.mutate({ docName: t.docName, initialText: old ?? '' })
  await writeDisk(t, text)
  if (!t.synced) {
    report(t.arg, 'via disk')
    return
  }

  // An editor may have opened the file since we looked.
  // If so, its document holds the old text, which the editor shows and would save back.
  try {
    const provider = await locate(t)
    if (typeof provider === 'string') {
      report(t.arg, 'via disk')
      return
    }
    const live = content(provider).toString()
    if (live === (old ?? '')) {
      await showCursor(t, provider, await commit(provider, text))
      report(t.arg, 'via disk, and via collab because it was opened in an editor meanwhile')
    } else if (live !== text) {
      throw new Error(
        'it was opened in an editor meanwhile, ' +
          'and its unsaved state matches neither the old nor the new text: check it with `read`',
      )
    }
    provider.destroy()
  } catch (e) {
    throw new Error(`${t.arg}: written to disk, but ${e instanceof Error ? e.message : String(e)}`)
  }
}

const VIA_COLLAB = 'via collab, not saved to disk yet'

// --- Commands ---

async function status(mdata: WorkspaceMetadata, files: string[]) {
  let out = ''
  for (const file of files) {
    const provider = await locate(target(mdata, file))
    if (typeof provider !== 'string') provider.destroy()
    out += `${typeof provider === 'string' ? provider : 'tracked'}\t${file}\n`
  }
  await print(out)
}

async function read(mdata: WorkspaceMetadata, file: string) {
  const t = target(mdata, file)
  const provider = await locate(t)
  if (typeof provider === 'string') {
    const disk = await readDisk(t)
    if (disk === undefined) throw new Error(`${file}: no such file`)
    report(file, 'via disk')
    return print(disk)
  }
  const text = content(provider).toString()
  provider.destroy()
  const disk = await readDisk(t).catch(() => null)
  const note =
    disk === undefined ? ', but deleted on disk' : disk === text ? ', same as on disk' : ', with changes not on disk'
  report(file, `via collab${note}`)
  await print(text)
}

async function edit(mdata: WorkspaceMetadata, file: string, input: string, dryRun: boolean) {
  const edits = parseEdits(input)
  const t = target(mdata, file)
  const provider = await locate(t)
  if (typeof provider === 'string') {
    const old = await readDisk(t)
    if (old === undefined) throw new Error(`${file}: no such file (use \`write\` to create it)`)
    const { text, lines } = applyEdits(file, old, edits)
    if (dryRun) {
      report(file, `would go via disk (dry run); ${matchedAt(lines)}`)
      return
    }
    return writeUntracked(t, old, text)
  }
  const disk = await readDisk(t).catch(() => null)
  if (disk === undefined) {
    provider.destroy()
    throw new Error(
      `${file}: has unsaved state but no longer exists on disk; it may have been renamed or deleted. ` +
        'Not editing it: use `write` to recreate it',
    )
  }
  const old = content(provider).toString()
  const { text, region, lines } = applyEdits(file, old, edits)
  if (dryRun || text === old) {
    provider.destroy()
    report(file, dryRun ? `would go via collab (dry run); ${matchedAt(lines)}` : 'unchanged')
    return
  }
  await commit(provider, text)
  await showCursor(t, provider, region)
  provider.destroy()
  report(file, VIA_COLLAB)
}

async function write(mdata: WorkspaceMetadata, file: string, text: string, dryRun: boolean) {
  const t = target(mdata, file)
  const provider = await locate(t)
  if (typeof provider === 'string') {
    const old = await readDisk(t)
    if (dryRun) {
      report(file, 'would go via disk (dry run)')
      return
    }
    return writeUntracked(t, old, text)
  }
  const disk = await readDisk(t).catch(() => null)
  const old = content(provider).toString()
  if (dryRun || (text === old && disk !== undefined)) {
    provider.destroy()
    report(file, dryRun ? `would go via collab${disk === undefined ? ' and disk' : ''} (dry run)` : 'unchanged')
    return
  }
  await showCursor(t, provider, await commit(provider, text))
  provider.destroy()
  if (disk !== undefined) {
    report(file, VIA_COLLAB)
    return
  }
  // A tracked file that was deleted or renamed: recreate it on disk too.
  try {
    await writeDisk(t, text)
  } catch (e) {
    throw new Error(`${file}: changed via collab, but recreating it on disk failed: ${String(e)}`)
  }
  report(file, 'via collab and disk (it had been deleted on disk)')
}

async function sync(mdata: WorkspaceMetadata, file: string) {
  const t = target(mdata, file)
  const provider = await locate(t)
  if (typeof provider === 'string') {
    report(file, `${provider}: the disk copy is the only one`)
    return
  }
  const text = content(provider).toString()
  provider.destroy()
  const disk = await readDisk(t).catch(() => null)
  if (disk === undefined)
    throw new Error(
      `${file}: has unsaved state but no longer exists on disk; it may have been renamed or deleted. ` +
        'Not syncing it: use `write` to recreate it',
    )
  if (disk === text) {
    report(file, 'already the same on disk')
    return
  }
  // Overwrites whatever is on disk, as saving in an editor does:
  // Workbench sets `files.saveConflictResolution` to `overwriteFileOnDisk`.
  await writeDisk(t, text)
  report(file, 'written to disk')
}

// --- Presence ---

type PresenceRequest = { name?: string } & (
  | { type: 'touch' | 'status' | 'stop' | 'clear' | 'collapse' }
  | { type: 'select'; docName: string; filePath: string; anchor: unknown; active: unknown }
)

/** Sends a request, with our name if we have one, to the running presence.
 * Returns its reply (its name, or for `status` a description), or `undefined` if none is running. */
async function askPresence(request: PresenceRequest): Promise<string | undefined> {
  const conn = net.createConnection(PRESENCE_SOCK)
  try {
    await once(conn, 'connect')
  } catch {
    return undefined
  }
  conn.end(JSON.stringify({ ...request, name: NAME }))
  let reply = ''
  for await (const chunk of conn.setEncoding('utf8')) reply += chunk
  return reply
}

/** Starts the presence unless it is running. */
async function startPresence(): Promise<{ name: string; started: boolean }> {
  const running = await askPresence({ type: 'touch' })
  if (running) return { name: running, started: false }
  await fs.mkdir(STATE_DIR, { recursive: true, mode: 0o700 })
  const log = await fs.open(PRESENCE_LOG, 'a')
  const child = spawn(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url), 'presence', 'serve'], {
    detached: true,
    stdio: ['ignore', 'pipe', log.fd],
  })
  await log.close()
  let out = ''
  for await (const chunk of child.stdout!.setEncoding('utf8')) out += chunk
  child.unref()
  if (out !== 'ready\n') throw new Error(`presence failed to start; see ${PRESENCE_LOG}`)
  return { name: NAME ?? 'Agent', started: true }
}

async function presence(command: string | undefined) {
  if (command === 'start') {
    const { name, started } = await startPresence()
    report(name, started ? 'online' : 'already online; idle timer reset')
    return
  }
  if (command === 'serve') return servePresence()
  if (command === 'status') return print(`${(await askPresence({ type: 'status' })) ?? 'offline'}\n`)
  if (command === 'stop') {
    const name = await askPresence({ type: 'stop' })
    report(name ?? 'presence', name ? 'offline' : 'was not online')
    return
  }
  if (command === 'clear' || command === 'collapse') {
    if (!(await askPresence({ type: command }))) throw new Error('presence is not running: use `presence start`')
    return
  }
  throw new UsageError('usage: presence start|stop|status|clear|collapse')
}

/** Runs the presence: stays online, with a cursor that follows the text it was put on, until stopped or idle. */
async function servePresence() {
  let name = NAME ?? 'Agent'
  const awareness = await joinAwareness(name)
  let cursor: { docName: string; filePath: string; anchor: Y.RelativePosition; active: Y.RelativePosition } | undefined
  let doc: HocuspocusProvider | undefined
  let highlight: NodeJS.Timeout | undefined
  const collapse = () => {
    if (cursor) cursor.anchor = cursor.active
  }

  const render = () => {
    let selection = null
    if (cursor && doc?.isSynced) {
      const anchor = Y.createAbsolutePositionFromRelativePosition(cursor.anchor, doc.document)
      const active = Y.createAbsolutePositionFromRelativePosition(cursor.active, doc.document)
      // Positions in updates that have not arrived yet
      if (!anchor || !active) return
      const text = content(doc).toString()
      const selections = [{ anchor: position(text, anchor.index), active: position(text, active.index) }]
      selection = { filePath: cursor.filePath, selections }
    }
    const current: unknown = awareness.awareness!.getLocalState()?.[AWARENESS_SELECTION_KEY] ?? null
    if (JSON.stringify(selection) !== JSON.stringify(current))
      awareness.setAwarenessField(AWARENESS_SELECTION_KEY, selection)
  }

  const handle = async (request: PresenceRequest): Promise<string> => {
    if (request.name && request.name !== name) {
      name = request.name
      const user = awareness.awareness!.getLocalState()?.[AWARENESS_USER_KEY] as object
      awareness.setAwarenessField(AWARENESS_USER_KEY, { ...user, name })
    }
    if (request.type === 'select') {
      if (doc?.configuration.name !== request.docName) {
        doc?.destroy()
        // The document exists: we only follow edits that were made in it.
        doc = await attach(request.docName, null)
        doc.document.on('update', render)
      }
      cursor = {
        ...request,
        anchor: Y.createRelativePositionFromJSON(request.anchor),
        active: Y.createRelativePositionFromJSON(request.active),
      }
      // Highlight the edit for a while, then leave just the cursor, out of the way of the text.
      clearTimeout(highlight)
      highlight = setTimeout(() => {
        collapse()
        render()
      }, HIGHLIGHT_MS)
    } else if (request.type === 'collapse') {
      collapse()
    } else if (request.type === 'clear') {
      cursor = undefined
      doc?.destroy()
      doc = undefined
    } else if (request.type === 'status') {
      const sel = (awareness.awareness!.getLocalState()?.[AWARENESS_SELECTION_KEY] ?? null) as {
        selections: { anchor: { line: number }; active: { line: number } }[]
      } | null
      const lines = sel?.selections[0] && [sel.selections[0].anchor.line + 1, sel.selections[0].active.line + 1]
      return `online as ${name}${cursor && lines ? `, cursor on ${cursor.docName} line ${lines.join('–')}` : ''}`
    }
    render()
    return name
  }

  const { promise: stopped, resolve: stop } = Promise.withResolvers<void>()
  let idle = setTimeout(stop, IDLE_MS)
  // A request is everything a client sends before ending its side of the connection; the reply follows.
  const server = net.createServer({ allowHalfOpen: true }, async conn => {
    let body = ''
    conn.setEncoding('utf8').on('data', (chunk: string) => (body += chunk))
    await once(conn, 'end')
    let request: PresenceRequest | undefined
    let reply: string
    try {
      request = JSON.parse(body) as PresenceRequest
      if (request.type !== 'status') {
        clearTimeout(idle)
        idle = setTimeout(stop, IDLE_MS)
      }
      reply = await handle(request)
    } catch (e) {
      reply = `error: ${String(e)}`
    }
    conn.end(reply, () => request?.type === 'stop' && stop())
  })
  await fs.rm(PRESENCE_SOCK, { force: true })
  server.listen(PRESENCE_SOCK)
  await once(server, 'listening')
  process.on('SIGTERM', stop).on('SIGINT', stop)
  process.stdout.end('ready\n')

  await stopped
  server.close()
  await fs.rm(PRESENCE_SOCK, { force: true })
  doc?.destroy()
  awareness.destroy()
}

// --- Main ---

async function readInput(file: string | undefined): Promise<string> {
  if (file === undefined && process.stdin.isTTY) throw new UsageError('expected input on standard input or with --file')
  try {
    return decodeText(file === undefined ? await buffer(process.stdin) : await fs.readFile(file), 'the input')
  } catch (e) {
    throw new UsageError(e instanceof Error ? e.message : String(e))
  }
}

async function main() {
  let args
  try {
    args = parseArgs({
      allowPositionals: true,
      options: { 'dry-run': { type: 'boolean' }, file: { type: 'string' } },
    })
  } catch (e) {
    throw new UsageError(e instanceof Error ? e.message : String(e))
  }
  const { values, positionals } = args
  const [command, ...files] = positionals
  const allowed: Record<string, string[]> = { edit: ['dry-run', 'file'], write: ['dry-run', 'file'] }
  const extra = Object.keys(values).find(o => !(allowed[command ?? ''] ?? []).includes(o))
  if (extra) throw new UsageError(`${command} does not take --${extra}`)

  if (command === 'presence') {
    if (files.length > 1) throw new UsageError('usage: presence start|stop|status|clear|collapse')
    return presence(files[0])
  }
  const usage: Record<string, string> = {
    status: 'status FILE...',
    read: 'read FILE',
    edit: 'edit FILE [--dry-run] [--file INPUT]',
    write: 'write FILE [--dry-run] [--file INPUT]',
    sync: 'sync FILE',
  }
  if (!command || !usage[command]) throw new UsageError(`usage: ${Object.values(usage).join(' | ')} | presence ...`)
  const [file] = files
  if (!file || (command !== 'status' && files.length > 1)) throw new UsageError(`usage: ${usage[command]}`)
  const input = command === 'edit' || command === 'write' ? await readInput(values.file) : ''

  const mdata = await readMetadata()
  if (command === 'status') await status(mdata, files)
  else if (command === 'read') await read(mdata, file)
  else if (command === 'edit') await edit(mdata, file, input, !!values['dry-run'])
  else if (command === 'write') await write(mdata, file, input, !!values['dry-run'])
  else await sync(mdata, file)
  // Any command keeps the presence from going idle.
  await askPresence({ type: 'touch' }).catch(() => undefined)
}

try {
  await main()
} catch (e) {
  process.exitCode = e instanceof UsageError ? 2 : 1
  process.stderr.write(`agent-collab: ${e instanceof Error ? e.message : String(e)}\n`)
}
collabSock?.destroy()
await trpcWs?.close()
process.exit()
