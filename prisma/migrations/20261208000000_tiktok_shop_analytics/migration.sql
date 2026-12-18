CREATE TABLE "TikTokShopConnection" (
  "id" TEXT NOT NULL, "shop" TEXT NOT NULL, "sellerId" TEXT, "sellerName" TEXT,
  "accessTokenEncrypted" TEXT, "refreshTokenEncrypted" TEXT,
  "accessTokenExpiresAt" TIMESTAMP(3), "refreshTokenExpiresAt" TIMESTAMP(3),
  "scopes" TEXT, "status" TEXT NOT NULL DEFAULT 'not_connected',
  "dataMode" TEXT NOT NULL DEFAULT 'live', "lastSyncedAt" TIMESTAMP(3),
  "lastError" TEXT, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "TikTokShopConnection_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "TikTokShopConnection_shop_key" ON "TikTokShopConnection"("shop");
CREATE INDEX "TikTokShopConnection_status_updatedAt_idx" ON "TikTokShopConnection"("status", "updatedAt");

CREATE TABLE "TikTokShopOrder" (
  "id" TEXT NOT NULL, "shop" TEXT NOT NULL, "externalOrderId" TEXT NOT NULL,
  "orderStatus" TEXT NOT NULL, "currency" TEXT NOT NULL,
  "grossAmount" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "sellerDiscount" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "platformDiscount" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "refundAmount" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "platformFee" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "shippingAmount" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "netPayout" DOUBLE PRECISION, "creatorId" TEXT, "creatorName" TEXT,
  "orderedAt" TIMESTAMP(3) NOT NULL,
  "syncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "TikTokShopOrder_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "TikTokShopOrder_shop_externalOrderId_key" ON "TikTokShopOrder"("shop", "externalOrderId");
CREATE INDEX "TikTokShopOrder_shop_orderedAt_idx" ON "TikTokShopOrder"("shop", "orderedAt");
CREATE INDEX "TikTokShopOrder_shop_orderStatus_orderedAt_idx" ON "TikTokShopOrder"("shop", "orderStatus", "orderedAt");
CREATE INDEX "TikTokShopOrder_shop_creatorId_orderedAt_idx" ON "TikTokShopOrder"("shop", "creatorId", "orderedAt");

CREATE TABLE "TikTokShopProduct" (
  "id" TEXT NOT NULL, "shop" TEXT NOT NULL, "externalProductId" TEXT NOT NULL,
  "title" TEXT NOT NULL, "sku" TEXT, "category" TEXT, "price" DOUBLE PRECISION,
  "currency" TEXT, "status" TEXT, "syncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "TikTokShopProduct_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "TikTokShopProduct_shop_externalProductId_key" ON "TikTokShopProduct"("shop", "externalProductId");
CREATE INDEX "TikTokShopProduct_shop_category_idx" ON "TikTokShopProduct"("shop", "category");
