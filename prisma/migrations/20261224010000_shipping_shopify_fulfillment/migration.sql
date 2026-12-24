ALTER TABLE "ShippingShipment"
  ADD COLUMN "fulfillmentStatus" TEXT NOT NULL DEFAULT 'not_requested',
  ADD COLUMN "shopifyFulfillmentId" TEXT,
  ADD COLUMN "fulfilledAt" TIMESTAMP(3);
