CREATE TABLE IF NOT EXISTS "SafepayWebhookEvent" (
  "eventId" TEXT NOT NULL,
  "eventType" TEXT NOT NULL,
  "payload" TEXT NOT NULL,
  "processedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SafepayWebhookEvent_pkey" PRIMARY KEY ("eventId")
);
CREATE INDEX IF NOT EXISTS "SafepayWebhookEvent_eventType_createdAt_idx"
  ON "SafepayWebhookEvent"("eventType", "createdAt");