import { z, ZodError } from 'zod'

/*
 * # Data validation
 *
 * - IDs are used in file paths and in URLs.
 *   They must never contain traversal characters (`/` and `.`).
 *   Project and user IDs are randomized strings (UUIDv4 and BetterAuth's custom ID format, respectively)
 * - Project and user names are not used in file paths, but may be used in URLs.
 *   We enforce alphanumeric ASCII names.
 *   Names are unique up to recasing, natively in the database (`COLLATE NOCASE`).
 *   Unicode names may be added in the future.
 */

/** String representation of a RFC 4122 UUID v4. */
export const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

/**
 * 32-character case-sensitive alphanumeric identifiers,
 * created internally by Better-auth or via Better-auth's generateId(32).
 */
export const BETTERAUTH_ID_RE = /^[a-zA-Z0-9]{32}$/

export const ALPHANUM_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/
export const TEMPLATE_ID_RE = /^[a-zA-Z0-9_-]+$/
/** An invitation code allowing visitors to register on the instance.
 * Embedded in synthetic emails via {@link invitedEmail}. */
export const INVITE_CODE_RE = /^[0-9a-f]{15}$/

export const zUserId = z.string().regex(BETTERAUTH_ID_RE, 'Invalid user ID')
export const zUserName = z.string().regex(ALPHANUM_NAME_RE, 'Invalid user name')
export const zValidateUserName = z.string('User name required').trim().regex(ALPHANUM_NAME_RE, 'Invalid user name')
export const zInviteCode = z.string().regex(INVITE_CODE_RE, 'Invalid invitation code')

export const zProjectId = z.string().regex(UUID_V4_RE, 'Invalid project ID')
export const zProjectName = z.string().regex(ALPHANUM_NAME_RE, 'Invalid project name')
export const zValidateProjectName = z
  .string('Project name required')
  .trim()
  .regex(ALPHANUM_NAME_RE, 'Invalid project name')
export const zTemplateId = z.string('Template ID required').regex(TEMPLATE_ID_RE, 'Invalid template ID')

/**
 * A conservative subset of identifiers for lake targets.
 * Forbid initial hyphens so that they can't accidentally resemble shell flags.
 */
export const LAKE_TARGET_RE = /^[A-Za-z0-9_][A-Za-z0-9_'.-]*$/

/**
 * Expected form of a toolchain (not necessarily exhaustive, must be command-line-argument-safe)
 * Examples: `lean4`, `leanprover/lean4:v4.32.1`, `leanprover/lean4-nightly:nightly-2026-08-27`
 */
export const EXPECTED_TOOLCHAIN_ID_RE = /^[a-z][a-z0-9:/_.-]*$/

/**
 * Expected form of a standard installed stable/beta/nightly toolchain.
 *  - If `match[1] === 'lean'`,
 *    then `match[2]` is a candidate for a tag of <https://github.com/leanprover-community/mathlib4>.
 *  - If `match[1] === 'lean4-nightly'`,
 *    then `match[2]` is a candidate for a tag of <https://github.com/leanprover-community/mathlib4-nightly-testing/>
 */
export const STANDARD_TOOLCHAIN_ID_RE = /^leanprover\/(lean4|lean4-nightly):([a-z0-9.-]+)$/

export const LEAN_STABLE_VERSION_RE = /^v4\.[0-9]+\.[0-9]+$/
export const LEAN_BETA_VERSION_RE = /^v4\.[0-9]+\.[0-9]+-rc[0-9]+$/
export const LEAN_NIGHTLY_VERSION_RE = /^nightly-[0-9-]+$/

/** Matches stable or beta Lean versions (not nightly) */
export const LEAN_VERSION_RE = /^v4\.(\d+)\.(\d+)(-rc(\d+))?$/

/**
 * Compares two lean versions matching `LEAN_VERSION_RE`.
 *
 * ```
 * leanVersionCompare("v4.1.3", "v4.32.2") < 0
 * leanVersionCompare("v4.30.4", "v4.31.0-rc1") < 0
 * leanVersionCompare("v4.31.1-rc10", "v4.31.0-rc9") > 0
 * ```
 */
export function leanVersionCompare(v1: string, v2: string) {
  const m1 = v1.match(LEAN_VERSION_RE)
  const m2 = v2.match(LEAN_VERSION_RE)
  if (!m1 || !m2) throw new Error(`Either ${v1} and/or ${v2} are not valid Lean version numbers`)
  const [primary1, primary2] = [Number(m1[1]), Number(m2[1])]
  if (primary1 !== primary2) return primary1 - primary2
  const [secondary1, secondary2] = [Number(m1[2]), Number(m2[2])]
  if (secondary1 !== secondary2) return secondary1 - secondary2
  if (!m1[4]) return m2[4] ? 1 : 0
  if (!m2[4]) return -1
  return Number(m1[4]) - Number(m2[4])
}

/**
 * Does a toolchain match STANDARD_TOOLCHAIN_ID_RE and do Lean, Mathlib, and CSLib
 * work with the lean module system at that version?
 *
 * For stable releases, returns true for v4.27.0 and beyond.
 * For nighties, very conservatively returns true in February 2026 and beyond.
 */
export function toolchainHasModules(toolchain: string) {
  const m = toolchain.match(STANDARD_TOOLCHAIN_ID_RE)
  if (!m) return false
  if (m[1] === 'lean4') {
    return LEAN_VERSION_RE.test(m[2]!) && leanVersionCompare(m[2]!, 'v4.27.0') >= 0
  }
  return LEAN_NIGHTLY_VERSION_RE.test(m[2]!) && m[2]! >= 'nightly-2026-02-01'
}

/**
 * Does a toolchain's tag-form identifier (e.g. `v4.38.0` or `nightly-2026-12-01`)
 * have support for creating and using `.ilean.mmap` files?
 */
export function toolchainHasIleanMmap(toolchainTag: string) {
  if (LEAN_VERSION_RE.test(toolchainTag)) {
    return leanVersionCompare(toolchainTag, 'v4.37.0') >= 0
  }
  if (LEAN_NIGHTLY_VERSION_RE.test(toolchainTag)) {
    return toolchainTag >= 'nightly-2026-12-14'
  }
  return false
}

/** Metadata of a Lean Workbench project workspace. */
export type WorkspaceMetadata = z.infer<typeof zWorkspaceMetadata>

/** Validator for {@link WorkspaceMetadata} */
export const zWorkspaceMetadata = z.object({
  /** Scheme, host, and port through which the browser reaches the workbench. */
  baseUrl: z.url(),
  /** User viewing/editing the current project. */
  viewer: z.object({
    name: z.string(),
    image: z.nullish(z.string()),
  }),
  /** Metadata about the current project. */
  project: z.object({
    name: z.string(),
    id: z.uuidv4(),
    owner: z.object({
      name: z.string(),
    }),
  }),
  /** Perspective. The origin URL for Workbench can be derived from baseUrl and perspective.id. */
  perspective: z.object({
    id: z.uuidv4(),
  }),
  /** Files that should be synced collaboratively across viewers.
   * Patterns are matched with minimatch. */
  syncPatterns: z.array(z.string()),
  /** Files that should be excluded from collaborative sync.
   * Patterns are matched with minimatch. */
  excludeSyncPatterns: z.array(z.string()).optional(),
})

/** Name of the `collab-server` UDS file. */
export const COLLAB_SOCKET_FILENAME = 'collab.sock'

/**
 * Where bwrap mounts the given project directory.
 */
/* v8 ignore next */
export const bwrapProjectDir = (projectName: string) => `/workspace/${projectName}/`

/** Path to workspace metadata file in VSCode bwraps. */
export const BWRAP_METADATA_PATH = '/workspace/.lean-workbench.json'

/** Directory for the collab-server socket shared by VSCode and collab-server bwraps. */
export const BWRAP_COLLAB_SOCK_DIR = '/workspace/.collab-server-socket'

/** Directory for collab-server's private state bound in collab-server bwraps. */
export const BWRAP_COLLAB_DATA_DIR = '/workspace/.collab-server-data'

/** Collab-server database path in the collab-server bwraps. */
export const BWRAP_COLLAB_DB_PATH = `${BWRAP_COLLAB_DATA_DIR}/collab.db`

/** Collab-server socket path in the VSCode and collab-server bwraps. */
export const BWRAP_COLLAB_SOCK_PATH = `${BWRAP_COLLAB_SOCK_DIR}/${COLLAB_SOCKET_FILENAME}`

/** An email address whose domain is guaranteed to be invalid by RFC 2606. */
export const invalidEmail = 'nonexistent@nonexistent.invalid'

/** Pseudo-email for the admin user */
export const adminEmail = 'admin@admin.localhost'

/** Minimum password length for user accounts. */
export const MIN_PASSWORD_LENGTH = 8

/** Maximum password length for user accounts (matching better-auth's default). */
export const MAX_PASSWORD_LENGTH = 128

export const zValidatePassword = z
  .string('Password required')
  .min(MIN_PASSWORD_LENGTH, `Password must be at least ${MIN_PASSWORD_LENGTH} characters`)
  .max(MAX_PASSWORD_LENGTH, `Password must be at most ${MAX_PASSWORD_LENGTH} characters`)

/** Pseudo-email for dev user number `n`. */
/* v8 ignore next */
export const devModeEmail = (n: number) => `dev${String(n)}@dev.localhost`

/** Synthetic email for an account registered via an invite code. */
export const invitedEmail = (username: string, code: string) => `${username}@invite-${code}.localhost`

/** Registration page URL for the given invitation code. */
export const inviteUrl = (baseUrl: string, code: string) => `${baseUrl}/invite/${code}`

/**
 * Dev password, used both as the password for the dev user,
 * and as the initAdminPassword in dev mode.
 */
export const devModePassword = 'devdevdev'

/** Return a string that describes the JSON value */
export function describeValue(value: unknown): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  return typeof value
}

/** A SQL LIKE pattern, for use with `ESCAPE '\'`,
 * matching strings that contain {@link s} literally. */
export function likeContainsPattern(s: string) {
  return `%${s.replace(/[\\%_]/g, '\\$&')}%`
}

/**
 * User identity objects
 * Must match the pattern of the inferred Prisma `User` type.
 */
export const zBaseUser = z.object({
  id: zUserId,
  name: zUserName,
  displayName: z.string().nullable().optional(),
  email: z.string(),
  image: z.string().nullable().optional(),
})

/**
 * User identity objects
 * Must match the pattern of the inferred Prisma `User` type.
 */
export type BaseUser = z.output<typeof zBaseUser>

/**
 * Project identity objects passed outside of the Next app.
 * Must match the pattern of the inferred Prisma `Project` type.
 */
export const zBaseProject = z.object({ id: zProjectId, name: zProjectName, readOnlyDeps: z.boolean() })

/**
 * Project identity objects passed outside of the Next app.
 * Must match the pattern of the inferred Prisma `Project` type.
 */
export type BaseProject = z.output<typeof zBaseProject>

/** Filesystem location of the unix domain socket that connects the next.js server to the shard manager */
export const SHARD_MANAGER_SOCK = '/tmp/lean-workbench/shard-manager.sock'

/**
 * Valid usernames must be valid labels in a domain name (e.g. '<name>.example.com').
 *
 * Before using this in Zod validation,
 * we need to migrate existing usernames that comply with `ALPHANUM_NAME_RE` but not `USERNAME_RE`.
 */
export const USERNAME_RE = /^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/

/**
 * Given a candidate string and a test for forbidden (e.g. "root") or already-in-use identifiers,
 * return an identifier that can be used as a label in a domain name (e.g. '<name>.example.com').
 * Labels must be 1 to 63 characters, alphanumeric-plus-hyphens, and cannot begin or end with a hyphen.
 *
 * The provided testIsOk function must be case insensitive, returning the same output on 'foo', 'Foo', and 'FOO'.
 * The function will only be called on valid domain name labels.
 */
export async function findSuitableLabelName(raw: string, testIsOk: (str: string) => Promise<boolean>) {
  // Replace all non-alphanumeric characters with hyphens, ensure the candidate starts with an alphanumeric character
  let candidate =
    raw
      .replaceAll(/[^A-Za-z0-9]/g, '-')
      .match(/[a-zA-Z0-9].*$/)?.[0]
      ?.slice(0, 63) ?? 'user'

  // Ensure candidate neither begins nor ends with a hyphen
  if (!candidate.match(USERNAME_RE)) candidate = candidate.match(/^[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?/)![0]

  if (await testIsOk(candidate)) return candidate

  // Trim candidate to 59 characters to have room for a hyphen + 3-digit disambiguation postfix
  candidate = candidate.match(/^[a-zA-Z0-9]([a-zA-Z0-9-]{0,57}[a-zA-Z0-9])?/)![0]

  for (let i = 1; i < 1000; i++) {
    if (await testIsOk(`${candidate}-${i}`)) return `${candidate}-${i}`
  }

  for (let i = 1; i < 1000; i++) {
    candidate = `user-${Math.floor(Math.random() * 1_000_000)}`
    if (await testIsOk(candidate)) return candidate
  }

  throw new Error('Unable to find an acceptable identifier')
}

type HasPerspectives = { perspectives: { lastAccessed: Date | null }[] }

/** Takes two objects with the shape of a project with an optional perspective.
 * Compares them for a sort by last-accessed-date descending, preferring some date over no date. */
export function compareLastAccessedDesc(a: HasPerspectives, b: HasPerspectives) {
  const ta = a.perspectives[0]?.lastAccessed ?? null
  const tb = b.perspectives[0]?.lastAccessed ?? null

  if (ta === null && tb === null) return 0
  if (ta === null) return 1
  if (tb === null) return -1
  return tb.getTime() - ta.getTime()
}

const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })
const UNITS: [Intl.RelativeTimeFormatUnit, number, number][] = [
  ['day', 1440, 2880], // With any lower cutoff, 47 hours ago gets printed as "yesterday"
  ['hour', 60, 70],
  ['minute', 1, 0],
]

/** Formats a time in the recent past as a relative time (future times and times more than 10 days ago will get absolute time) */
export function formatRecentDate(date: Date, now: number): string {
  const minutes_ago = Math.round((now - date.getTime()) / 60_000)
  if (minutes_ago < -1 || minutes_ago > 14_400 /* 10 days */) {
    return date.toLocaleString('en', { weekday: 'short', month: 'long', day: 'numeric', year: 'numeric' })
  }

  for (const [unit, size, cutoff] of UNITS) {
    if (minutes_ago > cutoff) {
      return rtf.format(-Math.floor(minutes_ago / size), unit)
    }
  }
  return 'just now'
}

/** Provide an informative string version of a thrown value, likely an error.

Zod errors detail the first Zod issue and an indication of whether there were other issues.
Regular errors return error.message.
Other types are cast to String. */
export function errorStr(e: unknown): string {
  if (e instanceof ZodError && e.issues.length > 0) {
    const n = e.issues.length
    const first = e.issues[0]!
    const pathMessage =
      first.path.length === 0
        ? ''
        : first.path.length > 1
          ? ` at path '${z.core.toDotPath(first.path)}'`
          : typeof first.path[0] === 'number'
            ? ` at index ${first.path[0]}`
            : ` at key '${String(first.path[0])}'`
    return first.message + pathMessage + (n === 1 ? '' : ` (+ ${n - 1} more error${n === 2 ? '' : 's'})`)
  }
  if (e instanceof Error) return e.message
  return String(e)
}

/** Ensure that an unknown has the form of an Error by wrapping it if appropriate. */
export function unknownAsError(e: unknown): Error {
  if (e instanceof Error) return e
  return new Error(String(e))
}
