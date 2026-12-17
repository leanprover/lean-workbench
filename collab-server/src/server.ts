import { once } from 'node:events'
import fs from 'node:fs'
import type { IncomingMessage } from 'node:http'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { Database } from '@hocuspocus/extension-database'
import { Server } from '@hocuspocus/server'
import {
  BWRAP_COLLAB_DATA_DIR,
  BWRAP_COLLAB_DB_PATH,
  BWRAP_COLLAB_SOCK_PATH,
  COLLAB_TOKEN_PARAM,
  COLLAB_TOKEN_RE,
  type CollabAccess,
  collabTokenPath,
} from '@leanprover/workbench-shared'
import { TRPCError } from '@trpc/server'
import * as Y from 'yjs'

import { COLLAB_TRPC_ROUTE, YTEXT_KEY } from './index'
import { collabRouter, trpcExtension } from './trpc'

// -- CLI --
if (process.argv.length !== 3) {
  console.error('Usage: node server.js <projectDir>')
  process.exit(1)
}
const projectDir = path.resolve(process.argv[2]!)

const socketPath = BWRAP_COLLAB_SOCK_PATH
const dbPath = BWRAP_COLLAB_DB_PATH

// -- TOKENS --
// Every connection carries a token that the shard manager registered for its editor session.

/** Look up what the given token entitles its session to, rejecting tokens the shard manager did not register. */
async function tokenAccess(token: string | null): Promise<CollabAccess> {
  if (!token || !COLLAB_TOKEN_RE.test(token)) throw new Error('Missing or malformed collab token')
  const access = await fs.promises.readFile(collabTokenPath(BWRAP_COLLAB_DATA_DIR, token), 'utf8').catch(() => null)
  if (access !== 'ro' && access !== 'rw') throw new Error('Unknown collab token')
  return access
}

function requestTokenAccess(req: IncomingMessage): Promise<CollabAccess> {
  // (A dummy host is prepended to make the URL parseable.)
  return tokenAccess(new URL(`http://localhost${req.url}`).searchParams.get(COLLAB_TOKEN_PARAM))
}

// -- DB --
const db = new DatabaseSync(dbPath)
db.exec('CREATE TABLE IF NOT EXISTS document (path TEXT PRIMARY KEY NOT NULL, data BLOB NOT NULL)')

const selectDocumentStatement = db.prepare('SELECT data FROM document WHERE path = ?')
const selectDocument = (path: string): Uint8Array | undefined =>
  (selectDocumentStatement.get(path) as { data: Uint8Array } | undefined)?.data
const upsertDocumentStatement = db.prepare(
  'INSERT INTO document (path, data) VALUES (?, ?) ON CONFLICT(path) DO UPDATE SET data = excluded.data',
)
const upsertDocument = (path: string, data: Uint8Array): void => {
  upsertDocumentStatement.run(path, data)
}
const documentExistsStatement = db.prepare('SELECT 1 FROM document WHERE path = ?')
const documentExists = (path: string): boolean => documentExistsStatement.get(path) !== undefined

// -- DOCUMENTS --

function openDocument(docName: string, initialText: string) {
  // Invariant: a document is considered 'open' iff it exists in the DB.
  if (documentExists(docName)) return
  const doc = new Y.Doc()
  doc.getText(YTEXT_KEY).insert(0, initialText)
  // We know !documentExists here since all operations in this function are synchronous
  upsertDocument(docName, Y.encodeStateAsUpdate(doc))
  doc.destroy()
}

/** Like {@link openDocument}, but takes the initial text from the project's files,
 * since a read-only session may not supply content of its own. */
function openDocumentFromDisk(docName: string) {
  if (documentExists(docName)) return
  const file = path.resolve(projectDir, docName)
  if (!file.startsWith(projectDir + path.sep)) throw new TRPCError({ code: 'BAD_REQUEST' })
  let text: string
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch {
    throw new TRPCError({ code: 'NOT_FOUND' })
  }
  openDocument(docName, text)
}

// -- HTTPS/WS SERVER --
const server = new Server({
  async onConnect({ requestParameters, connectionConfig }) {
    connectionConfig.readOnly = (await tokenAccess(requestParameters.get(COLLAB_TOKEN_PARAM))) === 'ro'
  },
  extensions: [
    trpcExtension(collabRouter, COLLAB_TRPC_ROUTE, async req => ({
      openDocument: (await requestTokenAccess(req)) === 'ro' ? openDocumentFromDisk : openDocument,
    })),
    new Database({
      async fetch({ documentName }) {
        return selectDocument(documentName) ?? null
      },
      async store({ documentName, state }) {
        upsertDocument(documentName, state)
      },
    }),
  ],
})

// `server.listen` exposes a port. We use a socket which needs direct `httpServer` access.
server.httpServer.listen(socketPath, () => {
  // Cosmetic monkey-patches to display the correct start screen. Server works regardless of these.
  Object.defineProperty(server, 'webSocketURL', {
    get: () => `ws+unix:${socketPath}`,
  })
  Object.defineProperty(server, 'httpURL', {
    get: () => `http+unix:${socketPath}`,
  })
  // Deliberate abstraction violation to call showStartScreen()
  ;(server as unknown as { showStartScreen(): void }).showStartScreen()

  // No need to call `onListen` hooks here since we don't register any.
})

await Promise.race([once(process, 'SIGINT'), once(process, 'SIGQUIT'), once(process, 'SIGTERM')])
console.log('Hocuspocus shutting down..')

await server.destroy()
db.close()
