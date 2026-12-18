import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import db from "../db.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, topic } = await authenticate.webhook(request);

  console.log(`Received ${topic} webhook for ${shop}`);

  // Remove store-scoped credentials, visitor data, and app data on uninstall.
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
  ]);

  return new Response();
};
