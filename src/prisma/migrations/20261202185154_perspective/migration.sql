-- CreateTable
CREATE TABLE "project_perspective" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "projectId" TEXT NOT NULL,
    "viewerId" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastAccessed" DATETIME,
    CONSTRAINT "project_perspective_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "project" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "project_perspective_viewerId_fkey" FOREIGN KEY ("viewerId") REFERENCES "user" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "project_perspective_viewerId_idx" ON "project_perspective"("viewerId");

-- CreateIndex
CREATE UNIQUE INDEX "project_perspective_projectId_viewerId_key" ON "project_perspective"("projectId", "viewerId");
