import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import db from "../db.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, topic } = await authenticate.webhook(request);
  console.log(`Received ${topic} compliance request for ${shop}; deleting shop-scoped app data.`);
  await db.$transaction([
    db.session.deleteMany({ where: { shop } }),
    db.expense.deleteMany({ where: { shop } }),
    db.orderLineCostSnapshot.deleteMany({ where: { shop } }),
    db.orderSyncJob.deleteMany({ where: { shop } }),
    db.marketingSpend.deleteMany({ where: { shop } }),
    db.adPlatformConnection.deleteMany({ where: { shop } }),
    db.adSpendDaily.deleteMany({ where: { shop } }),
    db.oAuthState.deleteMany({ where: { shop } }),
    db.attributionPixelConfig.deleteMany({ where: { shop } }),
    db.attributionTouchpoint.deleteMany({ where: { shop } }),
    db.privacyDataRequest.deleteMany({ where: { shop } }),
    db.apiRateLimit.deleteMany({ where: { shop } }),
  ]);
  return new Response(null, { status: 200 });
};
