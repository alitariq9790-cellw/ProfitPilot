CREATE TABLE "WooCommerceConnection" (
  "id" TEXT NOT NULL, "shop" TEXT NOT NULL, "storeUrl" TEXT NOT NULL,
  "consumerKeyEncrypted" TEXT NOT NULL, "consumerSecretEncrypted" TEXT NOT NULL,
  "currency" TEXT, "status" TEXT NOT NULL DEFAULT 'connected', "lastSyncedAt" TIMESTAMP(3),
  "lastError" TEXT, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL, CONSTRAINT "WooCommerceConnection_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "WooCommerceConnection_shop_key" ON "WooCommerceConnection"("shop");
CREATE INDEX "WooCommerceConnection_status_updatedAt_idx" ON "WooCommerceConnection"("status", "updatedAt");
CREATE TABLE "WooCommerceOrderSnapshot" (
  "id" TEXT NOT NULL, "connectionId" TEXT NOT NULL, "externalId" TEXT NOT NULL, "orderNumber" TEXT,
  "status" TEXT NOT NULL, "currency" TEXT NOT NULL, "total" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "subtotal" DOUBLE PRECISION NOT NULL DEFAULT 0, "totalTax" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "totalShipping" DOUBLE PRECISION NOT NULL DEFAULT 0, "totalRefunded" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "createdAtSource" TIMESTAMP(3) NOT NULL, "syncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "WooCommerceOrderSnapshot_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "WooCommerceOrderSnapshot_connectionId_externalId_key" ON "WooCommerceOrderSnapshot"("connectionId", "externalId");
CREATE INDEX "WooCommerceOrderSnapshot_connectionId_createdAtSource_idx" ON "WooCommerceOrderSnapshot"("connectionId", "createdAtSource");
CREATE INDEX "WooCommerceOrderSnapshot_connectionId_status_idx" ON "WooCommerceOrderSnapshot"("connectionId", "status");
CREATE TABLE "WooCommerceProductSnapshot" (
  "id" TEXT NOT NULL, "connectionId" TEXT NOT NULL, "externalId" TEXT NOT NULL, "name" TEXT NOT NULL,
  "sku" TEXT, "price" DOUBLE PRECISION, "stockQuantity" INTEGER, "status" TEXT,
  "syncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, CONSTRAINT "WooCommerceProductSnapshot_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "WooCommerceProductSnapshot_connectionId_externalId_key" ON "WooCommerceProductSnapshot"("connectionId", "externalId");
CREATE INDEX "WooCommerceProductSnapshot_connectionId_name_idx" ON "WooCommerceProductSnapshot"("connectionId", "name");
ALTER TABLE "WooCommerceOrderSnapshot" ADD CONSTRAINT "WooCommerceOrderSnapshot_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "WooCommerceConnection"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "WooCommerceProductSnapshot" ADD CONSTRAINT "WooCommerceProductSnapshot_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "WooCommerceConnection"("id") ON DELETE CASCADE ON UPDATE CASCADE;
