CREATE TABLE "ReturnIntelligenceCase" (
  "id" TEXT NOT NULL,
  "shop" TEXT NOT NULL,
  "externalRef" TEXT NOT NULL,
  "orderId" TEXT,
  "orderName" TEXT,
  "sku" TEXT,
  "reason" TEXT NOT NULL,
  "resolution" TEXT NOT NULL DEFAULT 'refund',
  "amount" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "currency" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'open',
  "notes" TEXT,
  "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ReturnIntelligenceCase_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ReturnIntelligenceCase_shop_externalRef_key" ON "ReturnIntelligenceCase"("shop","externalRef");
CREATE INDEX "ReturnIntelligenceCase_shop_occurredAt_idx" ON "ReturnIntelligenceCase"("shop","occurredAt");
CREATE INDEX "ReturnIntelligenceCase_shop_reason_idx" ON "ReturnIntelligenceCase"("shop","reason");
CREATE TABLE "SupplierPerformanceEvent" (
  "id" TEXT NOT NULL,
  "shop" TEXT NOT NULL,
  "supplierId" TEXT NOT NULL,
  "purchaseOrderId" TEXT,
  "eventType" TEXT NOT NULL,
  "severity" TEXT NOT NULL DEFAULT 'medium',
  "costImpact" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "currency" TEXT NOT NULL,
  "notes" TEXT,
  "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SupplierPerformanceEvent_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "SupplierPerformanceEvent_shop_supplierId_occurredAt_idx" ON "SupplierPerformanceEvent"("shop","supplierId","occurredAt");
CREATE INDEX "SupplierPerformanceEvent_shop_eventType_idx" ON "SupplierPerformanceEvent"("shop","eventType");
CREATE TABLE "ChargebackCase" (
  "id" TEXT NOT NULL,
  "shop" TEXT NOT NULL,
  "externalRef" TEXT NOT NULL,
  "orderId" TEXT,
  "orderName" TEXT,
  "reason" TEXT NOT NULL,
  "amount" DOUBLE PRECISION NOT NULL,
  "feeAmount" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "currency" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'needs_evidence',
  "dueAt" TIMESTAMP(3),
  "outcome" TEXT,
  "evidenceNotes" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ChargebackCase_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ChargebackCase_shop_externalRef_key" ON "ChargebackCase"("shop","externalRef");
CREATE INDEX "ChargebackCase_shop_status_dueAt_idx" ON "ChargebackCase"("shop","status","dueAt");
CREATE INDEX "ChargebackCase_shop_orderId_idx" ON "ChargebackCase"("shop","orderId");
