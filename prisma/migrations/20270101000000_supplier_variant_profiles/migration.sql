CREATE TABLE "SupplierVariantProfile" (
  "id" TEXT NOT NULL,
  "shop" TEXT NOT NULL,
  "supplierId" TEXT NOT NULL,
  "variantId" TEXT NOT NULL,
  "sku" TEXT,
  "leadTimeDays" INTEGER NOT NULL DEFAULT 14,
  "minimumOrderQuantity" INTEGER NOT NULL DEFAULT 1,
  "orderMultiple" INTEGER NOT NULL DEFAULT 1,
  "unitCost" DOUBLE PRECISION,
  "currency" TEXT NOT NULL DEFAULT 'USD',
  "notes" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "SupplierVariantProfile_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "SupplierVariantProfile_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "SupplierVariantProfile_shop_variantId_key" ON "SupplierVariantProfile"("shop", "variantId");
CREATE INDEX "SupplierVariantProfile_shop_supplierId_idx" ON "SupplierVariantProfile"("shop", "supplierId");
