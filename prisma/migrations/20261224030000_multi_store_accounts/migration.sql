CREATE TABLE "MerchantAccount" (
  "id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "MerchantAccount_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "MerchantStore" (
  "id" TEXT NOT NULL,
  "accountId" TEXT NOT NULL,
  "shop" TEXT NOT NULL,
  "displayName" TEXT,
  "currency" TEXT,
  "status" TEXT NOT NULL DEFAULT 'active',
  "linkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "MerchantStore_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "MerchantStore_shop_key" ON "MerchantStore"("shop");
CREATE INDEX "MerchantStore_accountId_status_idx" ON "MerchantStore"("accountId", "status");
ALTER TABLE "MerchantStore" ADD CONSTRAINT "MerchantStore_accountId_fkey"
  FOREIGN KEY ("accountId") REFERENCES "MerchantAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;
