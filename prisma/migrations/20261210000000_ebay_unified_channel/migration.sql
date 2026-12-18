CREATE TABLE "EbayConnection" (
  "id" TEXT NOT NULL, "shop" TEXT NOT NULL, "sellerUsername" TEXT,
  "accessTokenEncrypted" TEXT NOT NULL, "refreshTokenEncrypted" TEXT NOT NULL,
  "accessTokenExpiresAt" TIMESTAMP(3), "refreshTokenExpiresAt" TIMESTAMP(3),
  "environment" TEXT NOT NULL DEFAULT 'production', "currency" TEXT,
  "status" TEXT NOT NULL DEFAULT 'connected', "lastSyncedAt" TIMESTAMP(3), "lastError" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "EbayConnection_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "EbayConnection_shop_key" ON "EbayConnection"("shop");
CREATE INDEX "EbayConnection_status_updatedAt_idx" ON "EbayConnection"("status", "updatedAt");
CREATE TABLE "EbayOrderSnapshot" (
  "id" TEXT NOT NULL, "connectionId" TEXT NOT NULL, "externalId" TEXT NOT NULL, "orderNumber" TEXT,
  "orderStatus" TEXT NOT NULL, "fulfillmentStatus" TEXT, "currency" TEXT NOT NULL, "total" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "subtotal" DOUBLE PRECISION NOT NULL DEFAULT 0, "shipping" DOUBLE PRECISION NOT NULL DEFAULT 0, "tax" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "refunded" DOUBLE PRECISION NOT NULL DEFAULT 0, "createdAtSource" TIMESTAMP(3) NOT NULL,
  "updatedAtSource" TIMESTAMP(3), "syncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "EbayOrderSnapshot_pkey" PRIMARY KEY ("id"), CONSTRAINT "EbayOrderSnapshot_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "EbayConnection"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "EbayOrderSnapshot_connectionId_externalId_key" ON "EbayOrderSnapshot"("connectionId", "externalId");
CREATE INDEX "EbayOrderSnapshot_connectionId_createdAtSource_idx" ON "EbayOrderSnapshot"("connectionId", "createdAtSource");
CREATE INDEX "EbayOrderSnapshot_connectionId_orderStatus_idx" ON "EbayOrderSnapshot"("connectionId", "orderStatus");
CREATE TABLE "EbayOrderLineSnapshot" (
  "id" TEXT NOT NULL, "connectionId" TEXT NOT NULL, "orderExternalId" TEXT NOT NULL, "lineItemId" TEXT NOT NULL,
  "sku" TEXT, "title" TEXT NOT NULL, "quantity" INTEGER NOT NULL DEFAULT 1, "unitPrice" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "currency" TEXT NOT NULL, "itemId" TEXT, "syncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "EbayOrderLineSnapshot_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "EbayOrderLineSnapshot_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "EbayConnection"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "EbayOrderLineSnapshot_connectionId_orderExternalId_lineItemId_key" ON "EbayOrderLineSnapshot"("connectionId", "orderExternalId", "lineItemId");
CREATE INDEX "EbayOrderLineSnapshot_connectionId_sku_idx" ON "EbayOrderLineSnapshot"("connectionId", "sku");
CREATE TABLE "EbayListingSnapshot" (
  "id" TEXT NOT NULL, "connectionId" TEXT NOT NULL, "sku" TEXT NOT NULL, "title" TEXT, "quantity" INTEGER,
  "price" DOUBLE PRECISION, "currency" TEXT, "condition" TEXT, "imageUrl" TEXT, "listingStatus" TEXT NOT NULL DEFAULT 'inventory_item',
  "rawJson" TEXT, "syncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, CONSTRAINT "EbayListingSnapshot_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "EbayListingSnapshot_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "EbayConnection"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "EbayListingSnapshot_connectionId_sku_key" ON "EbayListingSnapshot"("connectionId", "sku");
CREATE INDEX "EbayListingSnapshot_connectionId_title_idx" ON "EbayListingSnapshot"("connectionId", "title");
CREATE TABLE "EbayFinanceTransaction" (
  "id" TEXT NOT NULL, "connectionId" TEXT NOT NULL, "externalId" TEXT NOT NULL, "orderId" TEXT, "transactionType" TEXT,
  "amount" DOUBLE PRECISION NOT NULL DEFAULT 0, "currency" TEXT NOT NULL, "transactionDate" TIMESTAMP(3) NOT NULL, "feeType" TEXT,
  "rawJson" TEXT, "syncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, CONSTRAINT "EbayFinanceTransaction_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "EbayFinanceTransaction_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "EbayConnection"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "EbayFinanceTransaction_connectionId_externalId_key" ON "EbayFinanceTransaction"("connectionId", "externalId");
CREATE INDEX "EbayFinanceTransaction_connectionId_transactionDate_idx" ON "EbayFinanceTransaction"("connectionId", "transactionDate");
CREATE INDEX "EbayFinanceTransaction_connectionId_orderId_idx" ON "EbayFinanceTransaction"("connectionId", "orderId");
