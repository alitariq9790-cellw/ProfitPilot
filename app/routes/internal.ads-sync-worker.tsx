import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { randomBytes, timingSafeEqual } from "node:crypto";
import prisma from "../db.server.js";
import { syncProvider } from "../lib/ad-platforms.server.js";
function authorized(request: Request) { const value = request.headers.get("authorization") || ""; const candidates = [process.env.ADS_SYNC_WORKER_SECRET, process.env.CRON_SECRET].filter((secret): secret is string => !!secret && /^[a-f0-9]{64}$/i.test(secret)); return candidates.some((secret) => value.length === 71 && value.startsWith("Bearer ") && timingSafeEqual(Buffer.from(value.slice(7)), Buffer.from(secret))); }
async function runWorker(request: Request) {
  if (request.method !== "POST" && request.method !== "GET") return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, POST" } });
  if (!authorized(request)) return new Response("Unauthorized", { status: 401 });
  const now = new Date();
  const connections = await prisma.adPlatformConnection.findMany({ where: { status: "connected", OR: [{ syncLeaseUntil: null }, { syncLeaseUntil: { lt: now } }] }, orderBy: { updatedAt: "asc" }, take: 20 });
  let processed = 0, skipped = 0;
  for (const connection of connections) {
    const lease = randomBytes(16).toString("hex");
    const claimed = await prisma.adPlatformConnection.updateMany({ where: { id: connection.id, status: "connected", OR: [{ syncLeaseUntil: null }, { syncLeaseUntil: { lt: now } }] }, data: { syncLeaseUntil: new Date(now.getTime() + 60 * 60_000), syncLeaseToken: lease } });
    if (!claimed.count) { skipped++; continue; }
    try {
      const imported = await syncProvider(connection);
      await prisma.adPlatformConnection.updateMany({ where: { id: connection.id, syncLeaseToken: lease }, data: { lastSyncedAt: new Date(), lastError: null, syncLeaseUntil: null, syncLeaseToken: null } });
      processed++; void imported;
    } catch {
      await prisma.adPlatformConnection.updateMany({ where: { id: connection.id, syncLeaseToken: lease }, data: { status: "connected", lastError: "Ad platform sync failed; the worker will retry on its next scheduled run.", syncLeaseUntil: null, syncLeaseToken: null } });
      processed++;
    }
  }
  await prisma.apiRateLimit.deleteMany({ where: { expiresAt: { lt: now } } });
  await prisma.privacyDataRequest.deleteMany({ where: { expiresAt: { lt: now } } });
  await prisma.attributionTouchpoint.deleteMany({ where: { occurredAt: { lt: new Date(Date.now() - 400 * 86400_000) } } });
  return Response.json({ processed, skipped });
};

export const loader = async ({ request }: LoaderFunctionArgs) => runWorker(request);
export const action = async ({ request }: ActionFunctionArgs) => runWorker(request);
