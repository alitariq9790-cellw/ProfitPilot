import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { enqueueOrderSync } from "../lib/sync-queue.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, payload } = await authenticate.webhook(request);
  const data = payload as { admin_graphql_api_id?: string; id?: number | string };
  const orderId = data.admin_graphql_api_id ?? (data.id ? `gid://shopify/Order/${data.id}` : "");
  if (!orderId) return new Response("Missing order ID", { status: 400 });
  await enqueueOrderSync(shop, orderId, "orders/updated");
  return new Response(null, { status: 200 });
};
