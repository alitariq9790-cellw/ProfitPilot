import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { enqueueOrderSync } from "../lib/sync-queue.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, payload } = await authenticate.webhook(request);
  const data = payload as { order_id?: number | string; order_admin_graphql_api_id?: string };
  const orderId = data.order_admin_graphql_api_id ?? (data.order_id ? `gid://shopify/Order/${data.order_id}` : "");
  if (!orderId) return new Response("Missing order ID on refund webhook", { status: 400 });
  await enqueueOrderSync(shop, orderId, "refunds/create");
  return new Response(null, { status: 200 });
};
