ALTER TABLE "Expense"
  ADD COLUMN IF NOT EXISTS "orderId" TEXT,
  ADD COLUMN IF NOT EXISTS "orderName" TEXT,
  ADD COLUMN IF NOT EXISTS "trackingCode" TEXT,
  ADD COLUMN IF NOT EXISTS "currencyCode" TEXT,
  ADD COLUMN IF NOT EXISTS "externalRef" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "Expense_shop_externalRef_key"
  ON "Expense"("shop", "externalRef");

CREATE INDEX IF NOT EXISTS "Expense_shop_orderId_idx"
  ON "Expense"("shop", "orderId");

CREATE INDEX IF NOT EXISTS "Expense_shop_trackingCode_idx"
  ON "Expense"("shop", "trackingCode");
