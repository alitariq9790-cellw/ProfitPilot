import { Form, useLoaderData } from "react-router";
import type { LoaderFunctionArgs } from "react-router";
import prisma from "../db.server";
import { requireActiveCustomer } from "../lib/customer-auth.server";
import { redirect } from "react-router";

export async function loader({ request }: LoaderFunctionArgs) {
  const { user, subscription: activeSubscription } = await requireActiveCustomer(request);
  if (!user) return redirect("/account/login");
  if (!activeSubscription) return redirect("/billing");

  const reference = new URL(request.url).searchParams.get("reference");
  const subscription = reference ? await prisma.billingSubscription.findFirst({
    where: { reference, userId: user.id },
    select: { status: true, planCode: true },
  }) : null;
  if (!subscription || !["ACTIVE", "TRIALING"].includes(subscription.status)) {
    return redirect("/account/shopify");
  }
  return { subscription };
}

export default function BillingSuccess() {
  const { subscription } = useLoaderData<typeof loader>();
  const active = subscription?.status === "ACTIVE" || subscription?.status === "TRIALING";
  return <main style={{ minHeight: "100vh", background: "#ffffff", color: "#173354", display: "grid", placeItems: "center", padding: 24, fontFamily: "Inter,system-ui,sans-serif" }}>
    <section style={{ width: "100%", maxWidth: 560, textAlign: "left", background: "#ffffff", border: "1px solid #d8e1ed", borderRadius: 18, padding: 36, boxShadow: "0 12px 40px rgba(18,43,73,.08)" }}>
      {active ? <>
        <p style={{ color: "#16805d", fontWeight: 800, letterSpacing: 1 }}>SUBSCRIPTION CONFIRMED</p>
        <h1>Connect your Shopify store</h1>
        <p style={{ color: "#536985", lineHeight: 1.7 }}>Your {subscription.planCode} subscription is active. Enter your Shopify store domain below to continue to Shopify's secure authorization.</p>
        <Form method="post" action="/auth/login" style={{ display: "grid", gap: 12, marginTop: 24 }}>
          <label htmlFor="shop" style={{ fontWeight: 700 }}>Shopify store domain</label>
          <input id="shop" name="shop" type="text" required autoCapitalize="none" spellCheck={false} placeholder="your-store.myshopify.com" style={{ padding: 14, border: "1px solid #cbd7e6", borderRadius: 9, color: "#173354", background: "#fff" }} />
          <button type="submit" style={{ padding: 15, border: 0, borderRadius: 9, background: "#173e70", color: "#fff", fontWeight: 800, cursor: "pointer" }}>Connect Shopify →</button>
        </Form>
      </> : <>
        <h1>Waiting for payment confirmation</h1>
        <p style={{ color: "#536985", lineHeight: 1.7 }}>We only unlock Shopify connection after a verified Creem subscription event confirms that your paid subscription or trial has started. This page may be refreshed after Creem sends its confirmation.</p>
        {subscription ? <p style={{ color: "#536985" }}>Current status: {subscription.status}</p> : <p style={{ color: "#536985" }}>We could not find this checkout reference. Please contact support.</p>}
        <a href={typeof window === "undefined" ? "/billing" : window.location.href} style={{ color: "#244f83" }}>Refresh this page</a>
      </>}
      <p style={{ marginTop: 24 }}><a href="/billing" style={{ color: "#244f83" }}>Return to billing</a></p>
    </section>
  </main>;
}
