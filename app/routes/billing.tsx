import { randomUUID } from "node:crypto";
import { Form, redirect, useActionData, useLoaderData } from "react-router";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import prisma from "../db.server";
import { getCustomerUser } from "../lib/customer-auth.server";
import { Safepay } from "@sfpy/node-sdk";

const plans = {
  foundation: { code: "foundation", name: "Foundation", amount: 23900, envKey: "SAFEPAY_FOUNDATION_PLAN_ID" },
  automate: { code: "automate", name: "Automate", amount: 54900, envKey: "SAFEPAY_AUTOMATE_PLAN_ID" },
} as const;

function getSafepayClient() {
  const apiKey = process.env.SAFEPAY_SECRET_KEY;
  if (!apiKey) throw new Error("Safepay secret key is not configured.");
  return new Safepay({
    environment: process.env.SAFEPAY_ENV === "production" ? "production" : "sandbox",
    apiKey,
    v1Secret: process.env.SAFEPAY_V1_SECRET || "",
    webhookSecret: process.env.SAFEPAY_WEBHOOK_SECRET || "",
  });
}

async function createSafepayCheckout(planId: string, reference: string, request: Request) {
  const safepay = getSafepayClient();
  const origin = new URL(request.url).origin;
  const token = await safepay.authorization.create();
  return safepay.checkout.createSubscriptionWithToken({
    planId,
    reference,
    authToken: token,
    redirectUrl: `${origin}/billing/complete?reference=${encodeURIComponent(reference)}`,
    cancelUrl: `${origin}/billing/cancel?reference=${encodeURIComponent(reference)}`,
  });
}

export async function loader({ request }: LoaderFunctionArgs) {
  const params = new URL(request.url).searchParams;
  const user = await getCustomerUser(request);
  return {
    plans: Object.values(plans).map(({ code, name, amount }) => ({ code, name, amount })),
    initialPlan: params.get("plan") === "automate" ? "automate" : "foundation",
    customer: user ? { firstName: user.firstName, lastName: user.lastName, email: user.email } : null,
  };
}

export async function action({ request }: ActionFunctionArgs) {
  const user = await getCustomerUser(request);
  if (!user) return { error: "Create or sign in to your ProfitPilot account before checkout.", needsAccount: true };

  const form = await request.formData();
  const planCode = String(form.get("plan") || "");
  if (!Object.prototype.hasOwnProperty.call(plans, planCode)) return { error: "Choose a valid plan." };
  const active = await prisma.billingSubscription.findFirst({ where: { userId: user.id, status: "ACTIVE" }, select: { id: true } });
  if (active) return redirect("/account/shopify");

  const plan = plans[planCode as keyof typeof plans];
  const planId = process.env[plan.envKey];
  if (!planId) return { error: `Safepay plan ID is missing. Configure ${plan.envKey} in this Preview environment.` };
  const reference = `pp_${randomUUID()}`;
  try {
    await prisma.billingSubscription.create({
      data: {
        reference,
        userId: user.id,
        firstName: user.firstName,
        lastName: user.lastName,
        customerEmail: user.email,
        planCode: plan.code,
        safepayPlanId: planId,
        status: "PENDING",
      },
    });
    const checkoutUrl = await createSafepayCheckout(planId, reference, request);
    return new Response(null, { status: 303, headers: { Location: checkoutUrl } });
  } catch (error) {
    console.error("Safepay checkout initialization failed", error);
    await prisma.billingSubscription.updateMany({ where: { reference, status: "PENDING" }, data: { status: "CHECKOUT_ERROR" } }).catch(() => undefined);
    return { error: "Unable to start Safepay checkout. Please try again." };
  }
}

export default function BillingPage() {
  const { plans: availablePlans, initialPlan, customer } = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  return <main style={{ minHeight: "100vh", background: "#ffffff", color: "#173354", padding: "56px 20px", fontFamily: "Inter,system-ui,sans-serif" }}>
    <div style={{ maxWidth: 900, margin: "0 auto" }}>
      <a href="/" style={{ color: "#244f83", textDecoration: "none" }}>← ProfitPilot</a>
      <h1 style={{ fontSize: 42, marginBottom: 8 }}>Choose your plan</h1>
      <p style={{ color: "#294568", fontSize: 17, fontWeight: 700 }}>Foundation $239/month · Automate $549/month</p>
      <p style={{ color: "#536985" }}>Secure recurring card payments are processed by Safepay. Your card details are entered on Safepay's hosted checkout, not stored by ProfitPilot.</p>
      {customer ? <p style={{padding:14,borderRadius:10,background:"#eef5ff",color:"#173354"}}>Account: <strong>{customer.firstName} {customer.lastName}</strong> · {customer.email}</p> : <p role="alert" style={{color:"#a12b36"}}>Please <a href="/account/signup">create a ProfitPilot account</a> or <a href="/account/login">sign in</a> before checkout.</p>}
      {result?.error && <p role="alert" style={{ color: "#b42318" }}>{result.error} {result.needsAccount && <a href="/account/signup">Create account</a>}</p>}
      <Form method="post" style={{ marginTop: 28, display: "grid", gap: 18 }}>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(240px,1fr))", gap: 16 }}>
          {availablePlans.map((plan) => <label key={plan.code} style={{ display: "block", border: "1px solid #d8e1ed", borderRadius: 14, padding: 20, background: "#ffffff", color: "#173354", cursor: "pointer", userSelect: "none" }}>
            <input type="radio" name="plan" value={plan.code} required defaultChecked={initialPlan === plan.code} style={{ width: 20, height: 20, accentColor: "#1d5da8", cursor: "pointer"}}/>
            <h2 style={{ margin: "12px 0 8px", color: "#173354" }}>{plan.name}</h2><p style={{ color: "#294568", fontWeight: 700, margin: 0 }}>{(plan.amount / 100).toFixed(2)} USD / month</p>
          </label>)}
        </div>
        <button type="submit" disabled={!customer} style={{ padding: 16, border: 0, borderRadius: 9, background: customer ? "#173e70" : "#9aa9bb", color: "#ffffff", fontWeight: 800, cursor: customer ? "pointer" : "not-allowed" }}>Continue to secure card checkout →</button>
      </Form>
      <p style={{ color: "#718198", fontSize: 13, marginTop: 16 }}><a href="/account/login" style={{ color: "#244f83" }}>Sign in to a different account</a></p>
      <p style={{ color: "#718198", fontSize: 12, marginTop: 24 }}>Subscriptions renew monthly until cancelled by ProfitPilot support. Contact us to request cancellation. Access is activated only after Safepay confirms the first successful payment.</p>
    </div>
  </main>;
}
