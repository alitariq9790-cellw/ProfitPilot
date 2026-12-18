ALTER TABLE "EbayOrderSnapshot" ADD COLUMN "paymentStatus" TEXT;

ALTER TABLE "EbayFinanceTransaction"
  ADD COLUMN "transactionStatus" TEXT,
  ADD COLUMN "bookingEntry" TEXT,
  ADD COLUMN "payoutId" TEXT;

CREATE TABLE "EbayPayoutSnapshot" (
  "id" TEXT NOT NULL,
  "connectionId" TEXT NOT NULL,
  "externalId" TEXT NOT NULL,
  "payoutStatus" TEXT,
  "amount" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "currency" TEXT NOT NULL,
  "payoutDate" TIMESTAMP(3),
  "transactionCount" INTEGER,
  "bankReference" TEXT,
  "payoutInstrumentType" TEXT,
  "payoutInstrumentLastFour" TEXT,
  "rawJson" TEXT,
  "syncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "EbayPayoutSnapshot_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "EbayPayoutSnapshot_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "EbayConnection"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "EbayPayoutSnapshot_connectionId_externalId_key" ON "EbayPayoutSnapshot"("connectionId", "externalId");
CREATE INDEX "EbayPayoutSnapshot_connectionId_payoutDate_idx" ON "EbayPayoutSnapshot"("connectionId", "payoutDate");
CREATE INDEX "EbayPayoutSnapshot_connectionId_payoutStatus_idx" ON "EbayPayoutSnapshot"("connectionId", "payoutStatus");

CREATE TABLE "EbayFundsSummarySnapshot" (
  "id" TEXT NOT NULL,
  "connectionId" TEXT NOT NULL,
  "totalFunds" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "availableFunds" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "processingFunds" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "fundsOnHold" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "currency" TEXT,
  "rawJson" TEXT,
  "capturedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "EbayFundsSummarySnapshot_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "EbayFundsSummarySnapshot_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "EbayConnection"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "EbayFundsSummarySnapshot_connectionId_key" ON "EbayFundsSummarySnapshot"("connectionId");
