CREATE TABLE "GeoExperimentRun" (
  "id" TEXT NOT NULL,
  "shop" TEXT NOT NULL,
  "experimentId" TEXT NOT NULL,
  "result" JSONB NOT NULL,
  "currency" TEXT NOT NULL,
  "source" TEXT NOT NULL DEFAULT 'server_recalculated',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "GeoExperimentRun_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "GeoExperimentRun_shop_experimentId_createdAt_idx"
  ON "GeoExperimentRun"("shop", "experimentId", "createdAt");

ALTER TABLE "GeoExperimentRun"
  ADD CONSTRAINT "GeoExperimentRun_experimentId_fkey"
  FOREIGN KEY ("experimentId") REFERENCES "GeoExperiment"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
