-- Create the experiment parent table before GeoExperimentRun adds its foreign key.
CREATE TABLE "GeoExperiment" (
  "id" TEXT NOT NULL,
  "shop" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'planned',
  "treatment" JSONB NOT NULL,
  "control" JSONB NOT NULL,
  "postStart" TIMESTAMP(3) NOT NULL,
  "postEnd" TIMESTAMP(3) NOT NULL,
  "preDays" INTEGER NOT NULL DEFAULT 28,
  "currency" TEXT,
  "result" JSONB,
  "notes" TEXT,
  "startedAt" TIMESTAMP(3),
  "completedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "GeoExperiment_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "GeoExperiment_shop_status_updatedAt_idx"
  ON "GeoExperiment"("shop", "status", "updatedAt");
CREATE INDEX "GeoExperiment_shop_postStart_idx"
  ON "GeoExperiment"("shop", "postStart");
