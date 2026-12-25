CREATE TABLE "ScheduledExecutiveReport" (
  "id" TEXT NOT NULL,
  "shop" TEXT NOT NULL,
  "recipientEmail" TEXT NOT NULL,
  "cadence" TEXT NOT NULL DEFAULT 'weekly',
  "currency" TEXT NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "lastSentAt" TIMESTAMP(3),
  "lastError" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ScheduledExecutiveReport_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ScheduledExecutiveReport_shop_key" ON "ScheduledExecutiveReport"("shop");
CREATE INDEX "ScheduledExecutiveReport_enabled_lastSentAt_idx" ON "ScheduledExecutiveReport"("enabled", "lastSentAt");
