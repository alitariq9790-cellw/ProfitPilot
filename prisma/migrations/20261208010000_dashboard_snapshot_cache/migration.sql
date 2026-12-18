CREATE TABLE "DashboardSnapshotCache" (
  "cacheKey" TEXT NOT NULL,
  "shop" TEXT NOT NULL,
  "rangeDays" INTEGER NOT NULL,
  "payload" JSONB,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "refreshLockUntil" TIMESTAMP(3),
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "DashboardSnapshotCache_pkey" PRIMARY KEY ("cacheKey")
);
CREATE INDEX "DashboardSnapshotCache_shop_rangeDays_idx" ON "DashboardSnapshotCache"("shop", "rangeDays");
CREATE INDEX "DashboardSnapshotCache_expiresAt_idx" ON "DashboardSnapshotCache"("expiresAt");
