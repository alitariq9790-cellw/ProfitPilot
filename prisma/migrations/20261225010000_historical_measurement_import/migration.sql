CREATE TABLE "MeasurementImport" (
  "id" TEXT NOT NULL,
  "shop" TEXT NOT NULL,
  "currency" TEXT NOT NULL,
  "startDate" TIMESTAMP(3) NOT NULL,
  "endDate" TIMESTAMP(3) NOT NULL,
  "orderCount" INTEGER NOT NULL,
  "spendRowCount" INTEGER NOT NULL,
  "warnings" JSONB NOT NULL,
  "data" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "MeasurementImport_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "MeasurementImport_shop_key" ON "MeasurementImport"("shop");
CREATE INDEX "MeasurementImport_shop_updatedAt_idx" ON "MeasurementImport"("shop", "updatedAt");
