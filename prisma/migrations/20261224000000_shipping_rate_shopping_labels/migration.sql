CREATE TABLE "ShippingShipment" (
  "id" TEXT NOT NULL,
  "shop" TEXT NOT NULL,
  "provider" TEXT NOT NULL,
  "providerShipmentId" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'quoted',
  "fromAddress" JSONB NOT NULL,
  "toAddress" JSONB NOT NULL,
  "parcel" JSONB NOT NULL,
  "rates" JSONB NOT NULL,
  "selectedRateId" TEXT,
  "carrier" TEXT,
  "service" TEXT,
  "amount" DOUBLE PRECISION,
  "currency" TEXT,
  "labelUrl" TEXT,
  "trackingCode" TEXT,
  "trackingUrl" TEXT,
  "orderId" TEXT,
  "orderName" TEXT,
  "purchasedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ShippingShipment_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ShippingShipment_shop_provider_providerShipmentId_key"
  ON "ShippingShipment"("shop", "provider", "providerShipmentId");
CREATE INDEX "ShippingShipment_shop_status_createdAt_idx"
  ON "ShippingShipment"("shop", "status", "createdAt");
CREATE INDEX "ShippingShipment_shop_trackingCode_idx"
  ON "ShippingShipment"("shop", "trackingCode");
