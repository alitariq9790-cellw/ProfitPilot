import prisma from "../db.server";

/**
 * AI and execution entitlements are resolved through the explicit Vexomera
 * merchant-account -> linked Shopify store -> owner -> subscription chain.
 * We deliberately do not infer ownership from a matching shop/customer email.
 */
export async function hasActiveAutomateSubscription(admin: { graphql: (query: string) => Promise<Response> }) {
  const response = await admin.graphql(`#graphql query VexomeraAutomateEntitlement { shop { myshopifyDomain } }`);
  const body = await response.json() as { data?: { shop?: { myshopifyDomain?: string | null } }; errors?: Array<{ message?: string }> };
  if (body.errors?.length) throw new Error("Could not verify the connected Shopify store.");
  const shop = String(body.data?.shop?.myshopifyDomain || "").trim().toLowerCase();
  if (!shop) return false;

  const store = await prisma.merchantStore.findFirst({
    where: { shop, status: "active" },
    select: { account: { select: { ownerUserId: true } } },
  });
  const ownerUserId = store?.account?.ownerUserId;
  if (!ownerUserId) return false;

  const subscription = await prisma.billingSubscription.findFirst({
    where: { userId: ownerUserId, planCode: "automate", status: "ACTIVE" },
    select: { id: true },
  });
  return Boolean(subscription);
}

export function requireAutomateEntitlement(allowed: boolean) {
  if (!allowed) throw new Response("An active Vexomera Automate subscription linked to this Shopify store is required for AI features and automated actions.", { status: 403 });
}
