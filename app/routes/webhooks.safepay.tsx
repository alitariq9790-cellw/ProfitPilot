import { createHmac, timingSafeEqual } from "node:crypto";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import prisma from "../db.server";

type SafepayEvent = {
  token?: string;
  id?: string;
  type?: string;
  data?: {
    id?: string;
    subscription_id?: string;
    reference?: string;
    plan_id?: string;
    customer_email?: string;
    transaction_id?: string;
    status?: string;
  };
};

async function findSubscription(data: NonNullable<SafepayEvent["data"]>) {
  if (data.reference) {
    const byReference = await prisma.billingSubscription.findUnique({ where: { reference: data.reference } });
    if (byReference) return byReference;
  }
  const subscriptionId = data.subscription_id || data.id;
  if (subscriptionId) {
    const bySafepayId = await prisma.billingSubscription.findUnique({ where: { safepaySubscriptionId: subscriptionId } });
    if (bySafepayId) return bySafepayId;
  }
  // Safepay's documented subscription payloads identify the customer and plan.
  // Only use this fallback when exactly one pending checkout matches.
  if (data.customer_email && data.plan_id) {
    const candidates = await prisma.billingSubscription.findMany({
      where: {
        customerEmail: data.customer_email.toLowerCase(),
        safepayPlanId: data.plan_id,
        status: { in: ["PENDING", "CHECKOUT_ERROR"] },
      },
      orderBy: { createdAt: "desc" },
      take: 2,
    });
    if (candidates.length === 1) return candidates[0];
  }
  return null;
}

async function applySubscriptionEvent(event: SafepayEvent) {
  const type = event.type || "";
  const data = event.data || {};
  if (!type.startsWith("subscription.")) return;

  const subscription = await findSubscription(data);
  if (!subscription) {
    throw new Error("No unique pending ProfitPilot subscription matched this Safepay event.");
  }

  const safepaySubscriptionId = data.subscription_id || data.id;
  const common = {
    ...(safepaySubscriptionId ? { safepaySubscriptionId } : {}),
    ...(data.transaction_id ? { lastTransactionId: data.transaction_id } : {}),
  };

  switch (type) {
    case "subscription.created":
      // Safepay can create a subscription in TRIALING status without
      // an initial charge. Grant trial access from this verified webhook.
      await prisma.billingSubscription.update({
        where: { id: subscription.id },
        data: {
          ...common,
          ...(data.status?.toUpperCase() === "TRIALING"
            ? { status: "TRIALING", activatedAt: subscription.activatedAt || new Date() }
            : {}),
        },
      });
      return;
    case "subscription.payment.succeeded":
    case "subscription.resumed":
      await prisma.billingSubscription.update({
        where: { id: subscription.id },
        data: { ...common, status: "ACTIVE", activatedAt: subscription.activatedAt || new Date() },
      });
      return;
    case "subscription.payment.failed":
    case "subscription.unpaid":
      // A failed billing cycle is not the same as a merchant-approved
      // cancellation. Keep it in a payment-attention state until a verified
      // cancellation event or an admin cancellation is received.
      await prisma.billingSubscription.update({
        where: { id: subscription.id },
        data: { ...common, status: "PAYMENT_FAILED" },
      });
      return;
    case "subscription.canceled":
    case "subscription.cancelled":
      await prisma.billingSubscription.update({
        where: { id: subscription.id },
        data: { ...common, status: "CANCELLED", cancelledAt: new Date() },
      });
      return;
    case "subscription.ended":
      await prisma.billingSubscription.update({
        where: { id: subscription.id },
        data: { ...common, status: "ENDED", cancelledAt: new Date() },
      });
      return;
    case "subscription.paused":
      await prisma.billingSubscription.update({
        where: { id: subscription.id },
        data: { ...common, status: "PAUSED" },
      });
      return;
    default:
      return;
  }
}

export async function loader(_args: LoaderFunctionArgs) {
  // Public health check so the merchant can verify this webhook URL before registering it in Safepay.
  return Response.json({ ok: true, service: "ProfitPilot Safepay webhook", accepts: ["POST"] });
}

export async function action({ request }: ActionFunctionArgs) {
  if (request.method !== "POST") {
    return new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });
  }
  const secret = process.env.SAFEPAY_WEBHOOK_SECRET;
  if (!secret) return Response.json({ error: "Webhook is not configured." }, { status: 503 });

  const raw = await request.text();
  const signature = request.headers.get("X-SFPY-SIGNATURE") || request.headers.get("x-sfpy-signature") || "";
  const expected = createHmac("sha256", secret).update(Buffer.from(raw, "utf8")).digest("hex");
  let valid = false;
  try {
    const a = Buffer.from(expected, "hex");
    const b = Buffer.from(signature, "hex");
    valid = a.length === b.length && a.length > 0 && timingSafeEqual(a, b);
  } catch {
    valid = false;
  }
  if (!valid) return Response.json({ error: "Invalid webhook signature." }, { status: 401 });

  let event: SafepayEvent;
  try {
    event = JSON.parse(raw) as SafepayEvent;
  } catch {
    return Response.json({ error: "Invalid JSON payload." }, { status: 400 });
  }
  // Safepay v2 documents the event identifier as "token"; older payloads may use "id".
  const eventId = event.token || event.id;
  if (!eventId || !event.type) return Response.json({ error: "Missing event identity." }, { status: 400 });

  let stored;
  try {
    stored = await prisma.safepayWebhookEvent.upsert({
      where: { eventId: String(eventId) },
      create: { eventId: String(eventId), eventType: String(event.type), payload: raw },
      update: {},
      select: { processedAt: true },
    });
  } catch (error) {
    console.error("Could not persist Safepay webhook", error);
    return Response.json({ error: "Could not persist webhook; Safepay may retry." }, { status: 500 });
  }

  if (stored.processedAt) return Response.json({ received: true, duplicate: true });

  try {
    await applySubscriptionEvent(event);
    await prisma.safepayWebhookEvent.update({
      where: { eventId: String(eventId) },
      data: { processedAt: new Date() },
    });
    return Response.json({ received: true });
  } catch (error) {
    // Leave processedAt empty. Safepay retries non-200 responses; a retry can safely reprocess this event.
    console.error("Safepay subscription webhook processing failed", { eventId, type: event.type, error });
    return Response.json({ error: "Webhook saved but not processed. Safepay should retry." }, { status: 500 });
  }
}
