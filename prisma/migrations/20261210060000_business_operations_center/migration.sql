CREATE TABLE "Supplier" (
  "id" TEXT NOT NULL, "shop" TEXT NOT NULL, "name" TEXT NOT NULL,
  "email" TEXT, "currency" TEXT NOT NULL DEFAULT 'USD', "notes" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Supplier_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Supplier_shop_name_key" ON "Supplier"("shop", "name");
CREATE INDEX "Supplier_shop_updatedAt_idx" ON "Supplier"("shop", "updatedAt");

CREATE TABLE "PurchaseOrder" (
  "id" TEXT NOT NULL, "shop" TEXT NOT NULL, "supplierId" TEXT NOT NULL,
  "reference" TEXT NOT NULL, "status" TEXT NOT NULL DEFAULT 'draft',
  "currency" TEXT NOT NULL, "subtotal" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "freight" DOUBLE PRECISION NOT NULL DEFAULT 0, "duties" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "otherCosts" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "orderedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expectedAt" TIMESTAMP(3), "notes" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "PurchaseOrder_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PurchaseOrder_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "PurchaseOrder_shop_reference_key" ON "PurchaseOrder"("shop", "reference");
CREATE INDEX "PurchaseOrder_shop_status_orderedAt_idx" ON "PurchaseOrder"("shop", "status", "orderedAt");

CREATE TABLE "SettlementRecord" (
  "id" TEXT NOT NULL, "shop" TEXT NOT NULL, "channel" TEXT NOT NULL,
  "externalRef" TEXT NOT NULL, "currency" TEXT NOT NULL,
  "expectedAmount" DOUBLE PRECISION NOT NULL, "receivedAmount" DOUBLE PRECISION NOT NULL,
  "settlementDate" TIMESTAMP(3) NOT NULL, "status" TEXT NOT NULL DEFAULT 'needs_review',
  "notes" TEXT, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "SettlementRecord_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "SettlementRecord_shop_channel_externalRef_key" ON "SettlementRecord"("shop", "channel", "externalRef");
CREATE INDEX "SettlementRecord_shop_settlementDate_idx" ON "SettlementRecord"("shop", "settlementDate");
CREATE INDEX "SettlementRecord_shop_status_idx" ON "SettlementRecord"("shop", "status");

CREATE TABLE "InventoryAdjustment" (
  "id" TEXT NOT NULL, "shop" TEXT NOT NULL, "channel" TEXT NOT NULL,
  "sku" TEXT NOT NULL, "quantity" INTEGER NOT NULL, "reason" TEXT NOT NULL,
  "reference" TEXT, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "InventoryAdjustment_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "InventoryAdjustment_shop_channel_sku_createdAt_idx" ON "InventoryAdjustment"("shop", "channel", "sku", "createdAt");

CREATE TABLE "CompetitorPriceObservation" (
  "id" TEXT NOT NULL, "shop" TEXT NOT NULL, "sku" TEXT NOT NULL,
  "competitorName" TEXT NOT NULL, "productUrl" TEXT,
  "observedPrice" DOUBLE PRECISION NOT NULL, "currency" TEXT NOT NULL,
  "observedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CompetitorPriceObservation_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "CompetitorPriceObservation_shop_sku_observedAt_idx" ON "CompetitorPriceObservation"("shop", "sku", "observedAt");
