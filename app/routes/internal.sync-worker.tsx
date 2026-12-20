import type { ActionFunctionArgs } from "react-router";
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
  return Response.json({ processed: jobs.length, completed, failed });
};


export const loader = async ({ request }: LoaderFunctionArgs) => runWorker(request);
export const action = async ({ request }: ActionFunctionArgs) => runWorker(request);
