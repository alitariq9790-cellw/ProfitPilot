import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Form, useActionData, useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import prisma from "../db.server";
import { createStoreLinkInvite, hashStoreLinkToken, normalizeShopDomain } from "../lib/store-linking.server";

async function requireVerifiedStoreOwner(shop: string) {
  const ownerSession = await prisma.session.findFirst({
    where: { shop, isOnline: true, accountOwner: true, expires: { gt: new Date() } },
    select: { id: true },
  });
  if (!ownerSession) {
    throw new Error("Store linking requires an active Shopify account-owner session. Open ProfitPilot as the store owner and try again.");
  }
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const membership = await prisma.merchantStore.findUnique({
    where: { shop: session.shop },
    include: { account: { include: { stores: { where: { status: "active" }, orderBy: { linkedAt: "asc" } } } } },
  });
  const pendingInvites = membership
    ? await prisma.storeLinkInvite.findMany({
        where: { accountId: membership.accountId, createdByShop: session.shop, consumedAt: null, expiresAt: { gt: new Date() } },
        orderBy: { createdAt: "desc" },
        take: 5,
        select: { id: true, expiresAt: true, createdAt: true },
      })
    : [];
  return {
    shop: session.shop,
    membership: membership ? {
      accountName: membership.account.name,
      stores: membership.account.stores.map((store) => ({
        shop: store.shop, displayName: store.displayName ?? store.shop, currency: store.currency,
      })),
    } : null,
    pendingInvites,
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const formData = await request.formData();
  const intent = String(formData.get("intent") ?? "");

  try {
    await requireVerifiedStoreOwner(session.shop);

    if (intent === "create-invite") {
      const existing = await prisma.merchantStore.findUnique({ where: { shop: session.shop } });
      let accountId = existing?.accountId;
      if (!accountId) {
        const created = await prisma.merchantAccount.create({
          data: {
            name: session.shop,
            stores: { create: { shop: session.shop, displayName: session.shop, status: "active" } },
          },
          select: { id: true },
        });
        accountId = created.id;
      }
      const token = createStoreLinkInvite();
      await prisma.storeLinkInvite.create({
        data: { accountId, tokenHash: token.tokenHash, createdByShop: session.shop, expiresAt: token.expiresAt },
      });
      const inviteUrl = new URL("/app/stores", request.url);
      inviteUrl.searchParams.set("invite", token.token);
      return { success: true, message: "Invitation created. It expires in 15 minutes and can be used once.", inviteUrl: inviteUrl.toString() };
    }

    if (intent === "redeem-invite") {
      const token = String(formData.get("token") ?? "").trim();
      const targetShop = normalizeShopDomain(session.shop);
      const tokenHash = hashStoreLinkToken(token);
      const invite = await prisma.storeLinkInvite.findUnique({ where: { tokenHash } });
      if (!invite || invite.createdByShop === targetShop || invite.expiresAt <= new Date() || invite.consumedAt) {
        return { success: false, message: "This invitation is invalid, expired, or already used." };
      }
      const existing = await prisma.merchantStore.findUnique({ where: { shop: targetShop } });
      if (existing && existing.accountId !== invite.accountId) {
        return { success: false, message: "This store is already linked to a different merchant account. Contact support before changing its ownership." };
      }
      await prisma.$transaction(async (tx) => {
        const claimed = await tx.storeLinkInvite.updateMany({
          where: { id: invite.id, tokenHash, consumedAt: null, expiresAt: { gt: new Date() } },
          data: { consumedAt: new Date() },
        });
        if (claimed.count !== 1) throw new Error("This invitation has already been used or expired.");
        const current = await tx.merchantStore.findUnique({ where: { shop: targetShop } });
        if (current && current.accountId !== invite.accountId) throw new Error("This store is already linked to a different merchant account.");
        if (!current) {
          await tx.merchantStore.create({
            data: { accountId: invite.accountId, shop: targetShop, displayName: targetShop, status: "active" },
          });
        }
      });
      return { success: true, message: "Store linked successfully. Refresh to view the merchant's linked stores." };
    }

    return { success: false, message: "Choose a valid store-linking action." };
  } catch (error) {
    return { success: false, message: error instanceof Error ? error.message : "Store linking could not be completed." };
  }
};

export default function StoresPage() {
  const data = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const inviteFromUrl = typeof window === "undefined" ? "" : new URLSearchParams(window.location.search).get("invite") ?? "";
  return (
    <s-page heading="Multi-store accounts">
      {result && <s-section><s-banner tone={result.success ? "success" : "critical"} heading={result.success ? "Store linking update" : "Action needs attention"}>{result.message}</s-banner>
        {result.inviteUrl && <s-box border="base" borderRadius="base" padding="base"><s-text-field label="One-time invitation link" value={result.inviteUrl} readOnly /><s-paragraph>Share this link with the owner of the other Shopify store. It expires in 15 minutes.</s-paragraph></s-box>}
      </s-section>}
      <s-section heading="Current Shopify store">
        <s-text>{data.shop}</s-text>
        <s-paragraph>Each store remains individually authenticated. A merchant account groups stores only after a verified store owner redeems a short-lived invitation.</s-paragraph>
      </s-section>
      <s-section heading="Link another store">
        <s-paragraph>Create an invitation from this store, then share it with the owner of the other Shopify store. The other owner must open the invitation while signed in to that store's ProfitPilot installation.</s-paragraph>
        <Form method="post"><input type="hidden" name="intent" value="create-invite" /><s-button variant="primary" type="submit">Create one-time invitation</s-button></Form>
      </s-section>
      <s-section heading="Redeem an invitation">
        <Form method="post">
          <input type="hidden" name="intent" value="redeem-invite" />
          <s-stack direction="block" gap="base">
            <s-text-field label="Invitation token" name="token" defaultValue={inviteFromUrl} placeholder="Paste the token from the invitation link" required />
            <s-button type="submit">Link this Shopify store</s-button>
          </s-stack>
        </Form>
      </s-section>
      <s-section heading={data.membership ? "Stores in this merchant account" : "Merchant account not linked yet"}>
        {!data.membership ? <s-paragraph>Create an invitation to establish this store's merchant account, then link additional stores.</s-paragraph> : <>
          <s-text>{data.membership.accountName}</s-text>
          <s-table>
            <s-table-header-row><s-table-header listSlot="primary">Store</s-table-header><s-table-header>Currency</s-table-header></s-table-header-row>
            <s-table-body>{data.membership.stores.map((store) => <s-table-row key={store.shop}><s-table-cell>{store.displayName}</s-table-cell><s-table-cell>{store.currency ?? "Not synced"}</s-table-cell></s-table-row>)}</s-table-body>
          </s-table>
          <s-banner tone="info">Store-level analytics remain isolated. Consolidated reporting is the next step and will keep each currency in a separate total unless an explicit exchange-rate source is configured.</s-banner>
        </>}
      </s-section>
      {data.pendingInvites.length > 0 && <s-section heading="Your active invitations"><s-text>{data.pendingInvites.length} unused invitation(s) created by this store. They expire automatically after 15 minutes.</s-text></s-section>}
    </s-page>
  );
}

export const headers: HeadersFunction = (args) => boundary.headers(args);
