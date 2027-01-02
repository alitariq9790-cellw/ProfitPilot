ALTER TABLE "ShippingShipment"
  ADD COLUMN "providerPurchaseId" TEXT,
  ADD COLUMN "refundId" TEXT,
  ADD COLUMN "refundStatus" TEXT,
  ADD COLUMN "refundedAt" TIMESTAMP(3),
  ADD COLUMN "cancelledAt" TIMESTAMP(3),
  ADD COLUMN "lastTrackingSyncAt" TIMESTAMP(3),
  ADD COLUMN "lastException" TEXT;
