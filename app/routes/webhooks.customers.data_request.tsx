import type { ActionFunctionArgs } from "react-router";
import { createHmac } from "node:crypto";
import { authenticate } from "../shopify.server";
import db from "../db.server";

function requestKey(customerId: unknown, orderIds: string[]) {
  const secret = process.env.APP_ENCRYPTION_KEY;
  if (!secret || !/^[a-f0-9]{64}$/i.test(secret)) throw new Error("APP_ENCRYPTION_KEY is not configured.");
  const derivedKey = createHmac("sha256", Buffer.from(secret, "hex")).update("softmarket:privacy-request-id:v1").digest();
  return createHmac("sha256", derivedKey).update(`${String(customerId ?? "unknown")}:${orderIds.slice().sort().join(",")}`).digest("hex");
}
export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, payload } = await authenticate.webhook(request);
  const data = payload as { customer?: { id?: string | number }; orders_requested?: Array<string | number> };
  const orderIds = (data.orders_requested ?? []).map(String).filter((id) => /^\d+$/.test(id) || /^gid:\/\/shopify\/Order\/\d+$/.test(id)).map((id) => id.startsWith("gid://") ? id : `gid://shopify/Order/${id}`);
  const [snapshots, touchpoints] = await Promise.all([
    db.orderLineCostSnapshot.findMany({ where: { shop, orderId: { in: orderIds } }, select: { orderId: true, orderName: true, orderLineItemId: true, productTitle: true, variantTitle: true, quantityAtCapture: true, unitCost: true, currencyCode: true, orderCreatedAt: true, capturedAt: true } }),
    db.attributionTouchpoint.findMany({ where: { shop, orderId: { in: orderIds } }, select: { orderId: true, eventName: true, url: true, referrer: true, utmSource: true, utmMedium: true, utmCampaign: true, occurredAt: true } }),
  ]);
  const report = { generatedAt: new Date().toISOString(), shop, requestedOrderCount: orderIds.length, storedOrderCostSnapshots: snapshots, orderLinkedAttributionEvents: touchpoints, note: "The app does not store customer names, email addresses, phone numbers or postal addresses. Pseudonymous visitor events that cannot be linked to a Shopify customer are not included in this order-based export." };
  await db.privacyDataRequest.upsert({
    where: { shop_requestKey: { shop, requestKey: requestKey(data.customer?.id, orderIds) } },
    create: { shop, requestKey: requestKey(data.customer?.id, orderIds), reportJson: JSON.stringify(report), expiresAt: new Date(Date.now() + 30 * 86400_000) },
    update: { reportJson: JSON.stringify(report), expiresAt: new Date(Date.now() + 30 * 86400_000) },
  });
  return new Response(null, { status: 200 });
};
