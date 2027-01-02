ALTER TABLE "PurchaseOrder"
  ADD COLUMN IF NOT EXISTS "sentAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "receivedAt" TIMESTAMP(3);

CREATE TABLE IF NOT EXISTS "PurchaseOrderLine" (
  "id" TEXT NOT NULL,
  "shop" TEXT NOT NULL,
  "purchaseOrderId" TEXT NOT NULL,
  "variantId" TEXT,
  "inventoryItemId" TEXT,
  "sku" TEXT,
  "title" TEXT NOT NULL,
  "quantity" INTEGER NOT NULL,
  "unitCost" DOUBLE PRECISION NOT NULL,
  "receivedQuantity" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "PurchaseOrderLine_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PurchaseOrderLine_purchaseOrderId_fkey" FOREIGN KEY ("purchaseOrderId") REFERENCES "PurchaseOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "PurchaseOrderLine_shop_purchaseOrderId_idx" ON "PurchaseOrderLine"("shop","purchaseOrderId");
CREATE INDEX IF NOT EXISTS "PurchaseOrderLine_shop_variantId_idx" ON "PurchaseOrderLine"("shop","variantId");

CREATE TABLE IF NOT EXISTS "PurchaseOrderReceipt" (
  "id" TEXT NOT NULL,
  "shop" TEXT NOT NULL,
  "purchaseOrderId" TEXT NOT NULL,
  "lineId" TEXT NOT NULL,
  "quantity" INTEGER NOT NULL,
  "locationId" TEXT NOT NULL,
  "inventoryAdjustmentId" TEXT,
  "idempotencyKey" TEXT NOT NULL,
  "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PurchaseOrderReceipt_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PurchaseOrderReceipt_purchaseOrderId_fkey" FOREIGN KEY ("purchaseOrderId") REFERENCES "PurchaseOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "PurchaseOrderReceipt_lineId_fkey" FOREIGN KEY ("lineId") REFERENCES "PurchaseOrderLine"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "PurchaseOrderReceipt_shop_purchaseOrderId_receivedAt_idx" ON "PurchaseOrderReceipt"("shop","purchaseOrderId","receivedAt");
CREATE INDEX IF NOT EXISTS "PurchaseOrderReceipt_shop_lineId_idx" ON "PurchaseOrderReceipt"("shop","lineId");

CREATE TABLE IF NOT EXISTS "ExternalIntegration" (
  "id" TEXT NOT NULL,
  "shop" TEXT NOT NULL,
  "provider" TEXT NOT NULL,
  "encryptedSecret" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'connected',
  "cursor" TEXT,
  "config" JSONB,
  "lastSyncedAt" TIMESTAMP(3),
  "lastError" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ExternalIntegration_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "ExternalIntegration_shop_provider_key" ON "ExternalIntegration"("shop","provider");
CREATE INDEX IF NOT EXISTS "ExternalIntegration_shop_status_idx" ON "ExternalIntegration"("shop","status");

CREATE TABLE IF NOT EXISTS "CarrierTracking" (
  "id" TEXT NOT NULL,
  "shop" TEXT NOT NULL,
  "provider" TEXT NOT NULL,
  "carrier" TEXT NOT NULL,
  "trackingCode" TEXT NOT NULL,
  "externalId" TEXT,
  "status" TEXT NOT NULL DEFAULT 'unknown',
  "statusDetail" TEXT,
  "estimatedDelivery" TIMESTAMP(3),
  "lastEventAt" TIMESTAMP(3),
  "rawStatus" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "CarrierTracking_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "CarrierTracking_shop_provider_trackingCode_key" ON "CarrierTracking"("shop","provider","trackingCode");
CREATE INDEX IF NOT EXISTS "CarrierTracking_shop_status_updatedAt_idx" ON "CarrierTracking"("shop","status","updatedAt");

CREATE TABLE IF NOT EXISTS "BankTransaction" (
  "id" TEXT NOT NULL,
  "shop" TEXT NOT NULL,
  "provider" TEXT NOT NULL,
  "externalId" TEXT NOT NULL,
  "amount" DOUBLE PRECISION NOT NULL,
  "currency" TEXT NOT NULL,
  "description" TEXT,
  "postedAt" TIMESTAMP(3) NOT NULL,
  "matchedPayoutRef" TEXT,
  "rawData" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "BankTransaction_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "BankTransaction_shop_provider_externalId_key" ON "BankTransaction"("shop","provider","externalId");
CREATE INDEX IF NOT EXISTS "BankTransaction_shop_postedAt_idx" ON "BankTransaction"("shop","postedAt");
CREATE INDEX IF NOT EXISTS "BankTransaction_shop_matchedPayoutRef_idx" ON "BankTransaction"("shop","matchedPayoutRef");

CREATE TABLE IF NOT EXISTS "AiOperatorPermission" (
  "id" TEXT NOT NULL,
  "shop" TEXT NOT NULL,
  "actionType" TEXT NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT false,
  "requiresApproval" BOOLEAN NOT NULL DEFAULT true,
  "maxQuantity" INTEGER,
  "maxValue" DOUBLE PRECISION,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "AiOperatorPermission_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "AiOperatorPermission_shop_actionType_key" ON "AiOperatorPermission"("shop","actionType");
CREATE INDEX IF NOT EXISTS "AiOperatorPermission_shop_enabled_idx" ON "AiOperatorPermission"("shop","enabled");

CREATE UNIQUE INDEX IF NOT EXISTS "PurchaseOrderReceipt_idempotencyKey_key" ON "PurchaseOrderReceipt"("idempotencyKey");
