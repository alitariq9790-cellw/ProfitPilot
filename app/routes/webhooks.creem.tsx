import { createHmac, timingSafeEqual } from "node:crypto";
import type { ActionFunctionArgs } from "react-router";
import prisma from "../db.server";

type CreemObject = {
  id?: string;
  status?: string;
  metadata?: Record<string, unknown> | null;
  product?: { id?: string } | string | null;
  customer?: { id?: string; email?: string; name?: string } | null;
  last_transaction_id?: string | null;
  current_period_end_date?: string | null;
};
type CreemEvent = { id?: string; eventType?: string; object?: CreemObject };

function safeSignatureMatch(expected: string, supplied: string) {
  try {
    const a = Buffer.from(expected, "hex");
    const b = Buffer.from(supplied.trim(), "hex");
    return a.length > 0 && a.length === b.length && timingSafeEqual(a, b);
  } catch { return false; }
}
function metadataReference(object: CreemObject) {
  const metadata = object.metadata || {};
  const custom = metadata.custom_data && typeof metadata.custom_data === "object"
    ? metadata.custom_data as Record<string, unknown> : {};
  const value = metadata.reference || custom.reference;
  return typeof value === "string" ? value : "";
}
function productId(object: CreemObject) {
  if (typeof object.product === "string") return object.product;
  return object.product?.id || "";
}
async function findSubscription(object: CreemObject) {
  const reference = metadataReference(object);
  if (reference) {
    const byReference = await prisma.billingSubscription.findUnique({ where: { reference } });
    if (byReference) return byReference;
  }
  if (object.id) {
    const byCreemId = await prisma.billingSubscription.findUnique({ where: { creemSubscriptionId: object.id } });
    if (byCreemId) return byCreemId;
  }
  const email = object.customer?.email?.toLowerCase();
  const product = productId(object);
  if (email && product) {
    const candidates = await prisma.billingSubscription.findMany({
      where: { customerEmail: email, creemProductId: product, status: { in: ["PENDING", "CHECKOUT_ERROR"] } },
      orderBy: { createdAt: "desc" },
      take: 2,
    });
    if (candidates.length === 1) return candidates[0];
  }
  return null;
}
async function applyEvent(event: CreemEvent) {
  const type = event.eventType || "";
  const object = event.object || {};
  if (!["subscription.trialing", "subscription.paid", "subscription.active", "subscription.canceled", "subscription.past_due", "subscription.expired", "subscription.paused", "subscription.update", "subscription.scheduled_cancel"].includes(type)) return;

  const subscription = await findSubscription(object);
  if (!subscription) throw new Error("No ProfitPilot checkout matched this Creem subscription event.");
  const creemSubscriptionId = object.id || undefined;
  const common = {
    ...(creemSubscriptionId ? { creemSubscriptionId } : {}),
    ...(object.last_transaction_id ? { lastTransactionId: object.last_transaction_id } : {}),
  };
  switch (type) {
    case "subscription.trialing":
      await prisma.billingSubscription.update({ where: { id: subscription.id }, data: { ...common, status: "TRIALING", activatedAt: subscription.activatedAt || new Date() } });
      return;
    case "subscription.paid":
      await prisma.billingSubscription.update({ where: { id: subscription.id }, data: { ...common, status: "ACTIVE", activatedAt: subscription.activatedAt || new Date() } });
      return;
    case "subscription.active":
      // Creem recommends subscription.paid for granting paid access; this event only synchronizes IDs.
      await prisma.billingSubscription.update({ where: { id: subscription.id }, data: common });
      return;
    case "subscription.canceled":
      await prisma.billingSubscription.update({ where: { id: subscription.id }, data: { ...common, status: "CANCELLED", cancelledAt: new Date() } });
      return;
    case "subscription.past_due":
      await prisma.billingSubscription.update({ where: { id: subscription.id }, data: { ...common, status: "PAYMENT_FAILED" } });
      return;
    case "subscription.expired":
      await prisma.billingSubscription.update({ where: { id: subscription.id }, data: { ...common, status: "ENDED", cancelledAt: new Date() } });
      return;
    case "subscription.paused":
      await prisma.billingSubscription.update({ where: { id: subscription.id }, data: { ...common, status: "PAUSED" } });
      return;
    case "subscription.update":
    case "subscription.scheduled_cancel":
      await prisma.billingSubscription.update({ where: { id: subscription.id }, data: common });
      return;
  }
}

export async function action({ request }: ActionFunctionArgs) {
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });
  const secret = process.env.CREEM_WEBHOOK_SECRET;
  if (!secret) return Response.json({ error: "Creem webhook is not configured." }, { status: 503 });
  const raw = await request.text();
  const signature = request.headers.get("creem-signature") || "";
  const expected = createHmac("sha256", secret).update(raw).digest("hex");
  if (!safeSignatureMatch(expected, signature)) return Response.json({ error: "Invalid webhook signature." }, { status: 401 });

  let event: CreemEvent;
  try { event = JSON.parse(raw) as CreemEvent; }
  catch { return Response.json({ error: "Invalid JSON payload." }, { status: 400 }); }
  if (!event.id || !event.eventType) return Response.json({ error: "Missing event identity." }, { status: 400 });

  let stored;
  try {
    stored = await prisma.creemWebhookEvent.upsert({
      where: { eventId: String(event.id) },
      create: { eventId: String(event.id), eventType: String(event.eventType), payload: raw },
      update: {},
      select: { processedAt: true },
    });
  } catch (error) {
    console.error("Could not persist Creem webhook", error);
    return Response.json({ error: "Could not persist webhook; Creem may retry." }, { status: 500 });
  }
  if (stored.processedAt) return Response.json({ received: true, duplicate: true });
  try {
    await applyEvent(event);
    await prisma.creemWebhookEvent.update({ where: { eventId: String(event.id) }, data: { processedAt: new Date() } });
    return Response.json({ received: true });
  } catch (error) {
    console.error("Creem subscription webhook processing failed", { eventId: event.id, eventType: event.eventType, error });
    return Response.json({ error: "Webhook saved but not processed. Creem should retry." }, { status: 500 });
  }
}
