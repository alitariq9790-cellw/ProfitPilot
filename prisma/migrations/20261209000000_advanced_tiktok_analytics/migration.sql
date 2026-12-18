ALTER TABLE "TikTokShopConnection" ADD COLUMN "shopCipher" TEXT;
ALTER TABLE "TikTokShopConnection" ADD COLUMN "region" TEXT NOT NULL DEFAULT 'ROW';
ALTER TABLE "TikTokShopProduct" ADD COLUMN "unitCost" DOUBLE PRECISION;

CREATE TABLE "TikTokShopOrderLine" (
 "id" TEXT NOT NULL, "shop" TEXT NOT NULL, "externalOrderId" TEXT NOT NULL,
 "externalLineId" TEXT NOT NULL, "externalProductId" TEXT, "productTitle" TEXT NOT NULL,
 "sku" TEXT, "quantity" INTEGER NOT NULL DEFAULT 1, "grossSales" DOUBLE PRECISION NOT NULL DEFAULT 0,
 "refundAmount" DOUBLE PRECISION NOT NULL DEFAULT 0, "unitCost" DOUBLE PRECISION,
 "creatorCommission" DOUBLE PRECISION NOT NULL DEFAULT 0, "currency" TEXT NOT NULL,
 "orderedAt" TIMESTAMP(3) NOT NULL, "syncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT "TikTokShopOrderLine_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "TikTokShopOrderLine_shop_externalLineId_key" ON "TikTokShopOrderLine"("shop","externalLineId");
CREATE INDEX "TikTokShopOrderLine_shop_externalProductId_orderedAt_idx" ON "TikTokShopOrderLine"("shop","externalProductId","orderedAt");
CREATE INDEX "TikTokShopOrderLine_shop_orderedAt_idx" ON "TikTokShopOrderLine"("shop","orderedAt");

CREATE TABLE "TikTokShopCreatorMetric" (
 "id" TEXT NOT NULL, "shop" TEXT NOT NULL, "creatorId" TEXT NOT NULL, "creatorName" TEXT NOT NULL,
 "periodStart" TIMESTAMP(3) NOT NULL, "periodEnd" TIMESTAMP(3) NOT NULL,
 "attributedGmv" DOUBLE PRECISION NOT NULL DEFAULT 0, "orders" INTEGER NOT NULL DEFAULT 0,
 "itemsSold" INTEGER NOT NULL DEFAULT 0, "commission" DOUBLE PRECISION NOT NULL DEFAULT 0,
 "currency" TEXT NOT NULL, "source" TEXT NOT NULL DEFAULT 'seller_affiliate_api',
 "syncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT "TikTokShopCreatorMetric_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "TikTokShopCreatorMetric_shop_creatorId_periodStart_periodEnd_key" ON "TikTokShopCreatorMetric"("shop","creatorId","periodStart","periodEnd");
CREATE INDEX "TikTokShopCreatorMetric_shop_periodStart_idx" ON "TikTokShopCreatorMetric"("shop","periodStart");

CREATE TABLE "TikTokShopVideoMetric" (
 "id" TEXT NOT NULL, "shop" TEXT NOT NULL, "videoId" TEXT NOT NULL, "creatorId" TEXT,
 "creatorName" TEXT, "title" TEXT, "thumbnailUrl" TEXT, "periodDate" TIMESTAMP(3) NOT NULL,
 "views" INTEGER NOT NULL DEFAULT 0, "productImpressions" INTEGER NOT NULL DEFAULT 0,
 "productClicks" INTEGER NOT NULL DEFAULT 0, "orders" INTEGER NOT NULL DEFAULT 0,
 "unitsSold" INTEGER NOT NULL DEFAULT 0, "gmv" DOUBLE PRECISION NOT NULL DEFAULT 0,
 "currency" TEXT NOT NULL, "rawMetrics" JSONB, "syncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT "TikTokShopVideoMetric_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "TikTokShopVideoMetric_shop_videoId_periodDate_key" ON "TikTokShopVideoMetric"("shop","videoId","periodDate");
CREATE INDEX "TikTokShopVideoMetric_shop_periodDate_idx" ON "TikTokShopVideoMetric"("shop","periodDate");
CREATE INDEX "TikTokShopVideoMetric_shop_creatorId_periodDate_idx" ON "TikTokShopVideoMetric"("shop","creatorId","periodDate");

CREATE TABLE "TikTokAdCreativeDaily" (
 "id" TEXT NOT NULL, "shop" TEXT NOT NULL, "advertiserId" TEXT NOT NULL, "adId" TEXT NOT NULL,
 "creativeId" TEXT, "creativeName" TEXT, "videoId" TEXT, "spendDate" TIMESTAMP(3) NOT NULL,
 "spend" DOUBLE PRECISION NOT NULL DEFAULT 0, "impressions" INTEGER NOT NULL DEFAULT 0,
 "clicks" INTEGER NOT NULL DEFAULT 0, "conversions" INTEGER NOT NULL DEFAULT 0,
 "attributedGmv" DOUBLE PRECISION NOT NULL DEFAULT 0, "currency" TEXT NOT NULL,
 "syncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT "TikTokAdCreativeDaily_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "TikTokAdCreativeDaily_shop_advertiserId_adId_spendDate_key" ON "TikTokAdCreativeDaily"("shop","advertiserId","adId","spendDate");
CREATE INDEX "TikTokAdCreativeDaily_shop_spendDate_idx" ON "TikTokAdCreativeDaily"("shop","spendDate");

CREATE TABLE "CustomerCohortMetric" (
 "id" TEXT NOT NULL, "shop" TEXT NOT NULL, "cohortMonth" TIMESTAMP(3) NOT NULL,
 "periodIndex" INTEGER NOT NULL, "customers" INTEGER NOT NULL DEFAULT 0,
 "retainedCustomers" INTEGER NOT NULL DEFAULT 0, "revenue" DOUBLE PRECISION NOT NULL DEFAULT 0,
 "currency" TEXT NOT NULL, "source" TEXT NOT NULL DEFAULT 'shopify_orders',
 "calculatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT "CustomerCohortMetric_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "CustomerCohortMetric_shop_cohortMonth_periodIndex_source_key" ON "CustomerCohortMetric"("shop","cohortMonth","periodIndex","source");
CREATE INDEX "CustomerCohortMetric_shop_cohortMonth_idx" ON "CustomerCohortMetric"("shop","cohortMonth");

CREATE TABLE "CustomDashboard" (
 "id" TEXT NOT NULL, "shop" TEXT NOT NULL, "name" TEXT NOT NULL, "description" TEXT,
 "layout" JSONB NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "updatedAt" TIMESTAMP(3) NOT NULL, CONSTRAINT "CustomDashboard_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "CustomDashboard_shop_updatedAt_idx" ON "CustomDashboard"("shop","updatedAt");

CREATE TABLE "SavedSqlReport" (
 "id" TEXT NOT NULL, "shop" TEXT NOT NULL, "name" TEXT NOT NULL, "description" TEXT,
 "queryTemplate" TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "updatedAt" TIMESTAMP(3) NOT NULL, CONSTRAINT "SavedSqlReport_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "SavedSqlReport_shop_updatedAt_idx" ON "SavedSqlReport"("shop","updatedAt");

CREATE TABLE "AiOperatorAction" (
 "id" TEXT NOT NULL, "shop" TEXT NOT NULL, "actionType" TEXT NOT NULL, "title" TEXT NOT NULL,
 "explanation" TEXT NOT NULL, "proposedPayload" JSONB NOT NULL,
 "status" TEXT NOT NULL DEFAULT 'pending_approval', "approvedBy" TEXT,
 "executedAt" TIMESTAMP(3), "result" JSONB, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT "AiOperatorAction_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "AiOperatorAction_shop_status_createdAt_idx" ON "AiOperatorAction"("shop","status","createdAt");

CREATE TABLE "TikTokShopProductMetric" (
 "id" TEXT NOT NULL, "shop" TEXT NOT NULL, "externalProductId" TEXT NOT NULL,
 "metricDate" TIMESTAMP(3) NOT NULL, "impressions" INTEGER NOT NULL DEFAULT 0,
 "clicks" INTEGER NOT NULL DEFAULT 0, "orders" INTEGER NOT NULL DEFAULT 0,
 "unitsSold" INTEGER NOT NULL DEFAULT 0, "buyers" INTEGER NOT NULL DEFAULT 0,
 "gmv" DOUBLE PRECISION NOT NULL DEFAULT 0, "currency" TEXT NOT NULL,
 "rawMetrics" JSONB, "syncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT "TikTokShopProductMetric_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "TikTokShopProductMetric_shop_externalProductId_metricDate_key" ON "TikTokShopProductMetric"("shop","externalProductId","metricDate");
CREATE INDEX "TikTokShopProductMetric_shop_metricDate_idx" ON "TikTokShopProductMetric"("shop","metricDate");
