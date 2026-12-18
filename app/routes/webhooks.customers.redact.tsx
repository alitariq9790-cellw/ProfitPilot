import type { ActionFunctionArgs } from "react-router";
import { createHmac } from "node:crypto";
import { authenticate } from "../shopify.server";
import db from "../db.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, payload } = await authenticate.webhook(request);
  const data = payload as { customer?: { id?: string | number }; orders_to_redact?: Array<string | number> };
  const orderIds = (data.orders_to_redact ?? []).map(String).filter((id) => /^\d+$/.test(id) || /^gid:\/\/shopify\/Order\/\d+$/.test(id)).map((id) => id.startsWith("gid://") ? id : `gid://shopify/Order/${id}`);
  await db.$transaction(async (tx) => {
    if (orderIds.length) {
      for (let i = 0; i < orderIds.length; i += 300) {
        const batch = orderIds.slice(i, i + 300);
        await tx.orderLineCostSnapshot.deleteMany({ where: { shop, orderId: { in: batch } } });
        await tx.orderSyncJob.deleteMany({ where: { shop, orderId: { in: batch } } });
        await tx.attributionTouchpoint.deleteMany({ where: { shop, orderId: { in: batch } } });
      }
    }
    // clientId is pseudonymous and is not mapped to Shopify customer IDs. Purge the shop's
    // remaining visitor journey data to avoid retaining a visitor record we cannot reliably identify.
    await tx.attributionTouchpoint.deleteMany({ where: { shop } });
    const secret = process.env.APP_ENCRYPTION_KEY;
    if (secret && /^[a-f0-9]{64}$/i.test(secret)) {
      const derivedKey = createHmac("sha256", Buffer.from(secret, "hex")).update("softmarket:privacy-request-id:v1").digest();
      const requestKey = createHmac("sha256", derivedKey).update(`${String(data.customer?.id ?? "unknown")}:${orderIds.slice().sort().join(",")}`).digest("hex");
      await tx.privacyDataRequest.deleteMany({ where: { shop, requestKey } });
    }
  });
  return new Response(null, { status: 200 });
};
