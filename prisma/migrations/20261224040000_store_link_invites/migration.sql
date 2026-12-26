CREATE TABLE "StoreLinkInvite" (
  "id" TEXT NOT NULL,
  "accountId" TEXT NOT NULL,
  "tokenHash" TEXT NOT NULL,
  "createdByShop" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "consumedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "StoreLinkInvite_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "StoreLinkInvite_tokenHash_key" ON "StoreLinkInvite"("tokenHash");
CREATE INDEX "StoreLinkInvite_accountId_expiresAt_idx" ON "StoreLinkInvite"("accountId", "expiresAt");
ALTER TABLE "StoreLinkInvite" ADD CONSTRAINT "StoreLinkInvite_accountId_fkey"
  FOREIGN KEY ("accountId") REFERENCES "MerchantAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;
