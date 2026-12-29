-- Add fields for owner-reviewed manual payments and fixed-term access.
ALTER TABLE "BillingSubscription" ADD COLUMN "paymentReference" TEXT;
ALTER TABLE "BillingSubscription" ADD COLUMN "paymentSubmittedAt" TIMESTAMP(3);
ALTER TABLE "BillingSubscription" ADD COLUMN "manualExpiresAt" TIMESTAMP(3);
ALTER TABLE "BillingSubscription" ADD COLUMN "adminNotes" TEXT;
