import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { decryptIntegrationSecret } from "../lib/external-integrations.server";
import { timingSafeEqual, randomBytes } from "node:crypto";
import prisma from "../db.server";
import { unauthenticated } from "../shopify.server";

const ORDER_QUERY = `#graphql
  query SyncOrderCostSnapshots($id: ID!, $after: String) {
    order(id: $id) { id name createdAt lineItems(first: 250, after: $after) { edges { node { id title quantity variant { id title inventoryItem { unitCost { amount currencyCode } } } } } pageInfo { hasNextPage endCursor } } }
  }`;
function authorized(request: Request) {
  const supplied = request.headers.get("authorization") || "";
  if (!supplied.startsWith("Bearer ")) return false;
  const token = supplied.slice(7);
  const candidates = [process.env.SYNC_WORKER_SECRET, process.env.CRON_SECRET].filter((value): value is string => !!value);
  return candidates.some((secret) => {
    const expected = Buffer.from(secret);
    const actual = Buffer.from(token);
    return expected.length === actual.length && timingSafeEqual(actual, expected);
  });
}
async function refreshCarrierTracking() {
  const now = new Date();
  const staleBefore = new Date(now.getTime() - 20 * 60 * 60_000);
  const integrations = await prisma.externalIntegration.findMany({
    where: { provider: { in: ["shippo", "easypost"] }, status: "connected" },
  });
  if (!integrations.length) return { considered: 0, refreshed: 0, failed: 0, skipped: 0 };
  const records = await prisma.carrierTracking.findMany({
    where: {
      OR: integrations.map((item) => ({ shop: item.shop, provider: item.provider })),
      status: { notIn: ["delivered", "returned", "Delivered", "Returned", "DELIVERED", "RETURNED"] },
      updatedAt: { lt: staleBefore },
    },
    orderBy: { updatedAt: "asc" },
    take: 50,
  });
  const credentials = new Map(integrations.map((item) => [item.shop + ":" + item.provider, item]));
  let refreshed = 0;
  let failed = 0;
  let skipped = 0;
  for (const record of records) {
    const integration = credentials.get(record.shop + ":" + record.provider);
    if (!integration || (record.provider === "easypost" && !record.externalId)) {
      skipped++;
      continue;
    }
    try {
      const secret = decryptIntegrationSecret(integration.encryptedSecret);
      const url = record.provider === "shippo"
        ? "https://api.goshippo.com/tracks/" + encodeURIComponent(record.carrier) + "/" + encodeURIComponent(record.trackingCode)
        : "https://api.easypost.com/v2/trackers/" + encodeURIComponent(record.externalId!);
      const headers = record.provider === "shippo"
        ? { Authorization: "ShippoToken " + secret }
        : { Authorization: "Basic " + Buffer.from(secret + ":").toString("base64") };
      const response = await fetch(url, { headers, signal: AbortSignal.timeout(12_000) });
      const body: any = await response.json();
      if (!response.ok) throw new Error(body?.detail || body?.error?.message || "Carrier API returned HTTP " + response.status);
      const tracker = body.tracking_status ? body : body.tracker || body;
      const providerStatus = String(tracker.tracking_status?.status || tracker.status || "unknown").toLowerCase();
      const status = providerStatus === "return_to_sender" || providerStatus === "returning" ? "returned" : providerStatus;
      const detail = tracker.tracking_status?.status_details || tracker.status_detail || tracker.status_details || null;
      const etaValue = tracker.eta || tracker.est_delivery_date || tracker.tracking_status?.eta;
      const eta = etaValue ? new Date(etaValue) : null;
      const events = tracker.tracking_history || tracker.tracking_details || [];
      const eventDates = events.map((event: any) => new Date(event.status_date || event.datetime || event.event_timestamp))
        .filter((date: Date) => Number.isFinite(date.getTime()));
      const lastEventAt = eventDates.length ? new Date(Math.max(...eventDates.map((date: Date) => date.getTime()))) : null;
      await prisma.carrierTracking.updateMany({
        where: { id: record.id, shop: record.shop },
        data: {
          status,
          statusDetail: detail ? String(detail).slice(0, 500) : null,
          estimatedDelivery: eta && Number.isFinite(eta.getTime()) ? eta : null,
          lastEventAt,
          externalId: tracker.object_id || record.externalId,
          rawStatus: body,
          updatedAt: new Date(),
        },
      });
      await prisma.externalIntegration.updateMany({
        where: { id: integration.id, shop: record.shop },
        data: { lastSyncedAt: new Date(), lastError: null },
      });
      refreshed++;
    } catch (error) {
      failed++;
      const message = error instanceof Error ? error.message : "Carrier refresh failed";
      console.error("Carrier tracking refresh failed", { trackingId: record.id, provider: record.provider, shop: record.shop, error: message });
      // Advance updatedAt so one provider outage cannot monopolize every worker run.
      await prisma.carrierTracking.updateMany({
        where: { id: record.id, shop: record.shop },
        data: { statusDetail: ("Refresh failed: " + message).slice(0, 500), updatedAt: new Date() },
      });
      await prisma.externalIntegration.updateMany({
        where: { id: integration.id, shop: record.shop },
        data: { lastError: message.slice(0, 500) },
      });
    }
  }
  return { considered: records.length, refreshed, failed, skipped };
}
async function runWorker(request: Request) {
  if (request.method !== "POST" && request.method !== "GET") return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, POST" } });
  if (!authorized(request)) return new Response("Unauthorized", { status: 401 });
  const now = new Date();
  const staleBefore = new Date(now.getTime() - 30 * 60_000);
  const jobs = await prisma.orderSyncJob.findMany({ where: { attempts: { lt: 8 }, OR: [{ status: "pending" }, { status: "processing", updatedAt: { lt: staleBefore } }] }, orderBy: { createdAt: "asc" }, take: 10 });
  let completed = 0, failed = 0;
  for (const job of jobs) {
    const lockToken = randomBytes(16).toString("hex");
    const claim = await prisma.orderSyncJob.updateMany({ where: { id: job.id, attempts: { lt: 8 }, OR: [{ status: "pending" }, { status: "processing", updatedAt: { lt: staleBefore } }] }, data: { status: "processing", attempts: { increment: 1 }, lockedAt: now, lockToken } });
    if (!claim.count) continue;
    try {
      const { admin } = await unauthenticated.admin(job.shop);
      let after: string | null = null, hasNext = true;
      while (hasNext) {
        const response = await admin.graphql(ORDER_QUERY, { variables: { id: job.orderId, after } });
        const body = await response.json() as any;
        if (body.errors?.length) throw new Error("Shopify GraphQL request failed.");
        const order = body.data?.order; if (!order) throw new Error("Shopify did not return this order.");
        for (const edge of order.lineItems?.edges ?? []) {
          const line = edge.node, cost = line.variant?.inventoryItem?.unitCost;
          if (!line.id || !cost || !Number.isFinite(Number(cost.amount))) continue;
          const where = { shop_orderLineItemId: { shop: job.shop, orderLineItemId: line.id } };
          const existing = await prisma.orderLineCostSnapshot.findUnique({ where, select: { captureSource: true } });
          const data = { shop: job.shop, orderId: order.id, orderName: order.name ?? null, orderLineItemId: line.id, productVariantId: line.variant?.id ?? null, productTitle: line.title || "Untitled product", variantTitle: line.variant?.title ?? null, quantityAtCapture: Number(line.quantity ?? 0), unitCost: Number(cost.amount), currencyCode: cost.currencyCode ?? null, orderCreatedAt: new Date(order.createdAt), captureSource: "background_webhook_sync" };
          if (!existing) await prisma.orderLineCostSnapshot.create({ data });
          else if (existing.captureSource === "dashboard_first_seen") await prisma.orderLineCostSnapshot.update({ where, data: { ...data, capturedAt: new Date() } });
        }
        hasNext = Boolean(order.lineItems?.pageInfo?.hasNextPage); after = order.lineItems?.pageInfo?.endCursor ?? null;
        if (hasNext && !after) throw new Error("Shopify returned no cursor for line-item pagination.");
      }
      await prisma.orderSyncJob.updateMany({ where: { id: job.id, lockToken }, data: { status: "completed", processedAt: new Date(), lastError: null, lockToken: null, lockedAt: null } }); completed++;
    } catch (error) {
      console.error("Order cost sync failed", { jobId: job.id, shop: job.shop, error });
      await prisma.orderSyncJob.updateMany({ where: { id: job.id, lockToken }, data: { status: job.attempts + 1 >= 8 ? "failed" : "pending", lastError: "Order cost sync failed; inspect server logs.", lockToken: null, lockedAt: null } }); failed++;
    }
  }
  await prisma.apiRateLimit.deleteMany({ where: { expiresAt: { lt: new Date() } } });
  await prisma.privacyDataRequest.deleteMany({ where: { expiresAt: { lt: new Date() } } });
  await prisma.attributionTouchpoint.deleteMany({ where: { occurredAt: { lt: new Date(Date.now() - 400 * 86400_000) } } });
  const carrierSync = await refreshCarrierTracking();
  return Response.json({ processed: jobs.length, completed, failed, carrierSync });
};


export const loader = async ({ request }: LoaderFunctionArgs) => runWorker(request);
export const action = async ({ request }: ActionFunctionArgs) => runWorker(request);
