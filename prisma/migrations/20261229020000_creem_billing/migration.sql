ALTER TABLE "BillingSubscription" ALTER COLUMN "safepayPlanId" DROP NOT NULL;
ALTER TABLE "BillingSubscription" ADD COLUMN "creemProductId" TEXT;
ALTER TABLE "BillingSubscription" ADD COLUMN "creemSubscriptionId" TEXT;
CREATE UNIQUE INDEX "BillingSubscription_creemSubscriptionId_key" ON "BillingSubscription"("creemSubscriptionId");
CREATE TABLE "CreemWebhookEvent" (
  "eventId" TEXT NOT NULL,
  "eventType" TEXT NOT NULL,
  "payload" TEXT NOT NULL,
  "processedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CreemWebhookEvent_pkey" PRIMARY KEY ("eventId")
);
CREATE INDEX "CreemWebhookEvent_eventType_createdAt_idx" ON "CreemWebhookEvent"("eventType", "createdAt");
