-- Give each cache refresh owner a unique fencing token. This prevents a
-- refresh whose lease expired from overwriting a newer refresh result.
ALTER TABLE "DashboardSnapshotCache"
ADD COLUMN "refreshLockToken" TEXT;
