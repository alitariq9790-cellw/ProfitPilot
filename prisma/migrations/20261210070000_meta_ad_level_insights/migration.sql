CREATE TABLE "MetaAdInsightDaily" (
  "id" TEXT NOT NULL,
  "shop" TEXT NOT NULL,
  "externalAccountId" TEXT NOT NULL,
  "adId" TEXT NOT NULL,
  "adName" TEXT NOT NULL,
  "adSetId" TEXT,
  "adSetName" TEXT,
  "campaignId" TEXT,
  "campaignName" TEXT,
  "spendDate" TIMESTAMP(3) NOT NULL,
  "spend" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "impressions" INTEGER NOT NULL DEFAULT 0,
  "clicks" INTEGER NOT NULL DEFAULT 0,
  "linkClicks" INTEGER NOT NULL DEFAULT 0,
  "ctr" DOUBLE PRECISION,
  "cpc" DOUBLE PRECISION,
  "cpm" DOUBLE PRECISION,
  "purchases" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "purchaseValue" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "purchaseRoas" DOUBLE PRECISION,
  "currency" TEXT NOT NULL,
  "syncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "MetaAdInsightDaily_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "MetaAdInsightDaily_shop_externalAccountId_adId_spendDate_key"
  ON "MetaAdInsightDaily"("shop", "externalAccountId", "adId", "spendDate");
CREATE INDEX "MetaAdInsightDaily_shop_spendDate_idx"
  ON "MetaAdInsightDaily"("shop", "spendDate");
CREATE INDEX "MetaAdInsightDaily_shop_campaignId_spendDate_idx"
  ON "MetaAdInsightDaily"("shop", "campaignId", "spendDate");
