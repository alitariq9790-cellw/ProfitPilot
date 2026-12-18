CREATE TABLE "BillingSubscription" (
  "id" TEXT NOT NULL,
  "reference" TEXT NOT NULL,
  "customerEmail" TEXT NOT NULL,
  "planCode" TEXT NOT NULL,
  "safepayPlanId" TEXT NOT NULL,
  "safepaySubscriptionId" TEXT,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "lastTransactionId" TEXT,
  "activatedAt" TIMESTAMP(3),
  "cancelledAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "BillingSubscription_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "BillingSubscription_reference_key" ON "BillingSubscription"("reference");
CREATE UNIQUE INDEX "BillingSubscription_safepaySubscriptionId_key" ON "BillingSubscription"("safepaySubscriptionId");
CREATE INDEX "BillingSubscription_customerEmail_createdAt_idx" ON "BillingSubscription"("customerEmail", "createdAt");
CREATE INDEX "BillingSubscription_status_createdAt_idx" ON "BillingSubscription"("status", "createdAt");
CREATE TABLE "SafepayWebhookEvent" (
  "eventId" TEXT NOT NULL,
  "eventType" TEXT NOT NULL,
  "payload" TEXT NOT NULL,
  "processedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SafepayWebhookEvent_pkey" PRIMARY KEY ("eventId")
);
CREATE INDEX "SafepayWebhookEvent_eventType_createdAt_idx" ON "SafepayWebhookEvent"("eventType", "createdAt");
