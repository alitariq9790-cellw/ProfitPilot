ALTER TABLE "MetaAdInsightDaily"
  ADD COLUMN "frequency" DOUBLE PRECISION,
  ADD COLUMN "qualityRanking" TEXT,
  ADD COLUMN "engagementRateRanking" TEXT,
  ADD COLUMN "conversionRateRanking" TEXT,
  ADD COLUMN "creativeThumbnailUrl" TEXT,
  ADD COLUMN "creativeImageUrl" TEXT,
  ADD COLUMN "creativeVideoId" TEXT,
  ADD COLUMN "creativeTitle" TEXT,
  ADD COLUMN "creativeBody" TEXT;

CREATE TABLE "MetaAdAttributionDaily" (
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
CREATE UNIQUE INDEX "MetaAdAttributionDaily_shop_externalAccountId_adId_spendDate_attributionWindow_key"
  ON "MetaAdAttributionDaily"("shop","externalAccountId","adId","spendDate","attributionWindow");
CREATE INDEX "MetaAdAttributionDaily_shop_spendDate_attributionWindow_idx"
  ON "MetaAdAttributionDaily"("shop","spendDate","attributionWindow");
CREATE INDEX "MetaAdAttributionDaily_shop_campaignId_spendDate_idx"
  ON "MetaAdAttributionDaily"("shop","campaignId","spendDate");
