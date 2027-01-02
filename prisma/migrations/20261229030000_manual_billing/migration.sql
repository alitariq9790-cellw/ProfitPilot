-- Add fields for owner-reviewed manual payments and fixed-term access.
ALTER TABLE "BillingSubscription" ADD COLUMN IF NOT EXISTS "paymentReference" TEXT;
ALTER TABLE "BillingSubscription" ADD COLUMN IF NOT EXISTS "paymentSubmittedAt" TIMESTAMP(3);
ALTER TABLE "BillingSubscription" ADD COLUMN IF NOT EXISTS "manualExpiresAt" TIMESTAMP(3);
ALTER TABLE "BillingSubscription" ADD COLUMN IF NOT EXISTS "adminNotes" TEXT;
