import { timingSafeEqual } from "node:crypto";
import type { ActionFunctionArgs } from "react-router";
import prisma from "../db.server";
function authorized(request: Request, secret: string | undefined) {
  const supplied = request.headers.get("authorization") || "";
  if (!secret || !/^[a-f0-9]{64}$/i.test(secret) || supplied.length !== 71 || !supplied.startsWith("Bearer ")) return false;
  return timingSafeEqual(Buffer.from(supplied.slice(7)), Buffer.from(secret));
}
export async function action({ request }: ActionFunctionArgs) {
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });
  if (!authorized(request, process.env.SAFEPAY_WORKER_SECRET)) return new Response("Unauthorized", { status: 401 });
  const events = await prisma.safepayWebhookEvent.findMany({ where: { processedAt: null }, orderBy: { createdAt: "asc" }, take: 20 });
  let processed = 0, failed = 0;
  for (const row of events) {
    try {
      const event = JSON.parse(row.payload);
      const data = event.data || {};
      const reference = String(data.reference || "");
      if (reference) {
        const subscription = await prisma.billingSubscription.findUnique({ where: { reference }, select: { id: true } });
        if (!subscription && String(event.type).startsWith("subscription.")) throw new Error("Subscription reference not found yet; retrying event.");
        if (event.type === "subscription.created") {
          await prisma.billingSubscription.updateMany({ where: { reference }, data: { safepaySubscriptionId: String(data.subscription_id || data.sub_id || "") || null } });
        } else if (event.type === "subscription.payment.succeeded") {
          await prisma.billingSubscription.updateMany({ where: { reference }, data: { status: "ACTIVE", safepaySubscriptionId: String(data.subscription_id || data.sub_id || "") || undefined, lastTransactionId: data.transaction_id ? String(data.transaction_id) : undefined, activatedAt: new Date() } });
        } else if (event.type === "subscription.payment.failed") {
          await prisma.billingSubscription.updateMany({ where: { reference }, data: { status: "PAYMENT_FAILED" } });
        } else if (event.type === "subscription.cancelled") {
          await prisma.billingSubscription.updateMany({ where: { reference }, data: { status: "CANCELLED", cancelledAt: new Date() } });
        }
      }
      await prisma.safepayWebhookEvent.updateMany({ where: { eventId: row.eventId, processedAt: null }, data: { processedAt: new Date() } });
      processed++;
    } catch (error) {
      console.error(`Safepay event processing failed: ${row.eventId}`, error);
      failed++;
    }
  }
  return Response.json({ fetched: events.length, processed, failed });
}
