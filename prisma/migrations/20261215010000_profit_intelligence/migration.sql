CREATE TABLE "ProfitTrendSnapshot" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "rangeDays" INTEGER NOT NULL,
    "snapshotDate" TIMESTAMP(3) NOT NULL,
    "revenue" DOUBLE PRECISION NOT NULL,
    "estimatedProfit" DOUBLE PRECISION NOT NULL,
    "margin" DOUBLE PRECISION NOT NULL,
    "shippingFees" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "paymentFees" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "refundRate" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ProfitTrendSnapshot_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ProfitTrendSnapshot_shop_rangeDays_snapshotDate_key" ON "ProfitTrendSnapshot"("shop", "rangeDays", "snapshotDate");
