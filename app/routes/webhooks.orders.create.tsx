import type { ActionFunctionArgs } from "react-router";
import { authenticate, unauthenticated } from "../shopify.server";
import prisma from "../db.server";

const ORDER_COST_QUERY = `#graphql
  query CaptureOrderLineCosts($id: ID!, $after: String) {
    order(id: $id) {
      id
      name
      createdAt
      lineItems(first: 250, after: $after) {
        edges { node { id title quantity variant { id title inventoryItem { unitCost { amount currencyCode } } } } }
        pageInfo { hasNextPage endCursor }
      }
    }
  }`;

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, topic, payload } = await authenticate.webhook(request);
  const orderId = (payload as { admin_graphql_api_id?: string }).admin_graphql_api_id;
  if (!orderId) return new Response("Missing order ID", { status: 400 });

  try {
    const { admin } = await unauthenticated.admin(shop);
    let after: string | null = null;
    let hasNextPage = true;
    while (hasNextPage) {
      const response = await admin.graphql(ORDER_COST_QUERY, { variables: { id: orderId, after } });
      const body = await response.json() as any;
      if (body.errors?.length) throw new Error(body.errors.map((e: any) => e.message).join("; "));
      const order = body.data?.order;
      if (!order) throw new Error("Shopify did not return the order.");
      for (const edge of order.lineItems?.edges ?? []) {
        const line = edge.node;
        const cost = line.variant?.inventoryItem?.unitCost;
        if (!line.id || !cost || !Number.isFinite(Number(cost.amount))) continue;
        const key = { shop_orderLineItemId: { shop, orderLineItemId: line.id } };
        const existing = await prisma.orderLineCostSnapshot.findUnique({ where: key, select: { captureSource: true } });
        const data = {
          shop, orderId: order.id, orderName: order.name ?? null, orderLineItemId: line.id,
          productVariantId: line.variant?.id ?? null, productTitle: line.title || "Untitled product",
          variantTitle: line.variant?.title ?? null, quantityAtCapture: Number(line.quantity ?? 0),
          unitCost: Number(cost.amount), currencyCode: cost.currencyCode ?? null,
          orderCreatedAt: new Date(order.createdAt), captureSource: "orders_create_webhook",
        };
        if (!existing) await prisma.orderLineCostSnapshot.create({ data });
        else if (existing.captureSource === "dashboard_first_seen") {
          await prisma.orderLineCostSnapshot.update({ where: key, data: { ...data, capturedAt: new Date() } });
        }
      }
      hasNextPage = Boolean(order.lineItems?.pageInfo?.hasNextPage);
      after = order.lineItems?.pageInfo?.endCursor ?? null;
      if (hasNextPage && !after) throw new Error("Shopify line-item pagination returned no cursor.");
    }
  } catch (error) {
    console.error(`Failed to save order cost snapshots for ${shop}:`, error);
    return new Response("Unable to capture order cost snapshots", { status: 500 });
  }

  console.log(`Captured order-line cost snapshots for ${shop} (${topic}).`);
  return new Response(null, { status: 200 });
};
