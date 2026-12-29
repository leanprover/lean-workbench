-- AlterTable
ALTER TABLE "user" ADD COLUMN "confirmedAt" DATETIME;
UPDATE "user" SET "confirmedAt" = CURRENT_TIMESTAMP;
