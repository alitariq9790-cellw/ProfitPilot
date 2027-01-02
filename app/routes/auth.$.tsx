import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { redirect } from "react-router";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import prisma from "../db.server";
import { requireActiveCustomer } from "../lib/customer-auth.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const { user, subscription } = await requireActiveCustomer(request);
  if (!user) return redirect("/account/login");
  if (!subscription) return redirect("/billing");

  const shop = session.shop;
  let account = await prisma.merchantAccount.findUnique({ where: { ownerUserId: user.id } });
  if (!account) {
    account = await prisma.merchantAccount.create({
      data: { name: `${user.firstName} ${user.lastName}`.trim() || user.email, ownerUserId: user.id },
    });
  }

  const existingStore = await prisma.merchantStore.findUnique({ where: { shop } });
  if (existingStore && existingStore.accountId !== account.id) {
    return redirect("/account/shopify?error=store_already_linked");
  }

  await prisma.merchantStore.upsert({
    where: { shop },
    create: { shop, accountId: account.id, displayName: shop },
    update: { status: "active" },
  });

  return redirect("/app");
};

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
