import prisma from "../db.server";

export async function enqueueOrderSync(shop: string, orderId: string, topic: string) {
  if (!shop || !orderId) throw new Error("Shop and order ID are required for sync jobs.");
  await prisma.orderSyncJob.upsert({
    where: { shop_orderId_topic: { shop, orderId, topic } },
    create: { shop, orderId, topic, status: "pending" },
    update: { status: "pending", lastError: null },
  });
}
