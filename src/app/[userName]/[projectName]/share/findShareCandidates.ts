import { likeContainsPattern } from '@leanprover/workbench-shared'

import type { PrismaClient } from '@/prisma/generated/client'

/** Up to 10 users, other than the owner and those the project is already shared with,
 * whose usernames contain {@link query} literally (case-insensitively for ASCII). */
export function findShareCandidates(db: PrismaClient, query: string, ownerId: string, projectId: string) {
  // Prisma's `contains` doesn't escape LIKE wildcards (`%`, `_`), so we use a raw LIKE.
  // `ESCAPE '\'` must stay in sync with `likeContainsPattern`.
  return db.$queryRaw<{ id: string; name: string; displayName: string | null; image: string | null }[]>`
    SELECT id, name, displayName, image FROM user
    WHERE name LIKE ${likeContainsPattern(query)} ESCAPE '\\'
      AND id != ${ownerId}
      AND id NOT IN (SELECT userId FROM project_share WHERE projectId = ${projectId})
      AND confirmedAt IS NOT NULL
    ORDER BY name
    LIMIT 10`
}
