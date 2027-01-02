import prisma from "../db.server";
export async function hasActiveAutomateSubscription(admin: { graphql: (query: string) => Promise<Response> }) {
  const response = await admin.graphql(`#graphql query VexomeraAutomateEntitlement { shop { email } }`);
  const body = await response.json() as { data?: { shop?: { email?: string | null } }; errors?: Array<{ message?: string }> };
  if (body.errors?.length) throw new Error("Could not verify the Shopify billing email.");
  const email = String(body.data?.shop?.email || "").trim().toLowerCase();
  if (!email) return false;
  const subscription = await prisma.billingSubscription.findFirst({ where: { customerEmail: { equals: email, mode: "insensitive" }, planCode: "automate", status: "ACTIVE" }, select: { id: true } });
  return Boolean(subscription);
}
export function requireAutomateEntitlement(allowed: boolean) {
  if (!allowed) throw new Response("An active Vexomera Automate subscription is required for AI features and automated actions.", { status: 403 });
}
