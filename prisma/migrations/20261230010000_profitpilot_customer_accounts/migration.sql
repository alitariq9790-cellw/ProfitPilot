CREATE TABLE "ProfitPilotUser" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "firstName" TEXT NOT NULL,
    "lastName" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ProfitPilotUser_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ProfitPilotUser_email_key" ON "ProfitPilotUser"("email");

ALTER TABLE "MerchantAccount"
ADD COLUMN "ownerUserId" TEXT;

ALTER TABLE "BillingSubscription"
ADD COLUMN "userId" TEXT;

CREATE UNIQUE INDEX "MerchantAccount_ownerUserId_key" ON "MerchantAccount"("ownerUserId");
CREATE INDEX "BillingSubscription_userId_status_idx" ON "BillingSubscription"("userId", "status");

ALTER TABLE "MerchantAccount"
ADD CONSTRAINT "MerchantAccount_ownerUserId_fkey"
FOREIGN KEY ("ownerUserId") REFERENCES "ProfitPilotUser"("id")
ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "BillingSubscription"
ADD CONSTRAINT "BillingSubscription_userId_fkey"
FOREIGN KEY ("userId") REFERENCES "ProfitPilotUser"("id")
ON DELETE SET NULL ON UPDATE CASCADE;
