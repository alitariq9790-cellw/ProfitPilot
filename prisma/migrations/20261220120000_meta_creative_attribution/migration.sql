ALTER TABLE "MetaAdInsightDaily"
  ADD COLUMN IF NOT EXISTS "frequency" DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS "qualityRanking" TEXT,
  ADD COLUMN IF NOT EXISTS "engagementRateRanking" TEXT,
  ADD COLUMN IF NOT EXISTS "conversionRateRanking" TEXT,
  ADD COLUMN IF NOT EXISTS "creativeThumbnailUrl" TEXT,
  ADD COLUMN IF NOT EXISTS "creativeImageUrl" TEXT,
  ADD COLUMN IF NOT EXISTS "creativeVideoId" TEXT,
  ADD COLUMN IF NOT EXISTS "creativeTitle" TEXT,
  ADD COLUMN IF NOT EXISTS "creativeBody" TEXT;

CREATE TABLE IF NOT EXISTS "MetaAdAttributionDaily" (
  "id" TEXT NOT NULL,
  "shop" TEXT NOT NULL,
  "externalAccountId" TEXT NOT NULL,
  "adId" TEXT NOT NULL,
  "campaignId" TEXT,
  "adSetId" TEXT,
  "spendDate" TIMESTAMP(3) NOT NULL,
  "attributionWindow" TEXT NOT NULL,
  "purchases" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "purchaseValue" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "currency" TEXT NOT NULL,
  "syncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "MetaAdAttributionDaily_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "MetaAdAttributionDaily_shop_externalAccountId_adId_spendDate_attributionWindow_key"
  ON "MetaAdAttributionDaily"("shop","externalAccountId","adId","spendDate","attributionWindow");
CREATE INDEX IF NOT EXISTS "MetaAdAttributionDaily_shop_spendDate_attributionWindow_idx"
  ON "MetaAdAttributionDaily"("shop","spendDate","attributionWindow");
CREATE INDEX IF NOT EXISTS "MetaAdAttributionDaily_shop_campaignId_spendDate_idx"
  ON "MetaAdAttributionDaily"("shop","campaignId","spendDate");
