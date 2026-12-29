import { randomUUID } from "node:crypto";
import { Form, useActionData, useLoaderData } from "react-router";
import { useState } from "react";
import type { CSSProperties } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import prisma from "../db.server";

const plans = {
  foundation: { code: "foundation", name: "Foundation", amount: 23900, envKey: "SAFEPAY_FOUNDATION_PLAN_ID" },
  automate: { code: "automate", name: "Automate", amount: 54900, envKey: "SAFEPAY_AUTOMATE_PLAN_ID" },
} as const;

function safepayHosts() {
  const env = process.env.SAFEPAY_ENV || "sandbox";
  return {
    env,
    api: process.env.SAFEPAY_HOST || (env === "production" ? "https://api.getsafepay.com" : "https://sandbox.api.getsafepay.com"),
    checkout: process.env.SAFEPAY_CHECKOUT_HOST || (env === "production" ? "https://getsafepay.com" : "https://sandbox.api.getsafepay.com"),
  };
}

async function createSafepayCheckout(planId: string, reference: string, request: Request) {
  const secret = process.env.SAFEPAY_SECRET_KEY;
  if (!secret) throw new Error("Safepay secret key is not configured.");
  const { env, api, checkout } = safepayHosts();
  const tokenResponse = await fetch(`${api}/client/passport/v1/token`, {
    method: "POST",
    headers: { "X-SFPY-MERCHANT-SECRET": secret, "Content-Type": "application/json" },
    body: "{}",
  });
  if (!tokenResponse.ok) throw new Error(`Safepay authentication failed (${tokenResponse.status}).`);
  const tokenJson = await tokenResponse.json() as { data?: string };
  if (!tokenJson.data) throw new Error("Safepay did not return an authentication token.");
  const origin = new URL(request.url).origin;
  const params = new URLSearchParams({
    plan_id: planId,
    auth_token: tokenJson.data,
    env,
    redirect_url: `${origin}/billing/complete?reference=${encodeURIComponent(reference)}`,
    cancel_url: `${origin}/billing/cancel?reference=${encodeURIComponent(reference)}`,
    reference,
  });
  return `${checkout}/checkout/auth/login?${params.toString()}`;
}

export async function loader({ request }: LoaderFunctionArgs) {
  const params = new URL(request.url).searchParams;
  return {
    plans: Object.values(plans).map(({ code, name, amount }) => ({ code, name, amount })),
    initial: {
      firstName: params.get("firstName") || "",
      lastName: params.get("lastName") || "",
      email: params.get("email") || "",
      plan: params.get("plan") === "automate" ? "automate" : "foundation",
    },
  };
}

export async function action({ request }: ActionFunctionArgs) {
  const form = await request.formData();
  const firstName = String(form.get("firstName") || "").trim();
  const lastName = String(form.get("lastName") || "").trim();
  const email = String(form.get("email") || "").trim().toLowerCase();
  const planCode = String(form.get("plan") || "");
  if (!firstName || firstName.length > 80 || !lastName || lastName.length > 80) return { error: "Enter your first and last name." };
  if (!/^\\S+@\\S+\\.\\S+$/.test(email)) return { error: "Enter a valid email address." };
  if (!Object.prototype.hasOwnProperty.call(plans, planCode)) return { error: "Choose a valid plan." };
  const plan = plans[planCode as keyof typeof plans];
  const planId = process.env[plan.envKey];
  if (!planId) return { error: `Safepay plan ID is missing. Configure ${plan.envKey} in this Preview environment.` };
  const reference = `pp_${randomUUID()}`;
  try {
    await prisma.billingSubscription.create({
      data: { reference, firstName, lastName, customerEmail: email, planCode: plan.code, safepayPlanId: planId, status: "PENDING" },
    });
    const checkoutUrl = await createSafepayCheckout(planId, reference, request);
    return new Response(null, { status: 303, headers: { Location: checkoutUrl } });
  } catch (error) {
    console.error("Safepay checkout initialization failed", error);
    await prisma.billingSubscription.updateMany({ where: { reference, status: "PENDING" }, data: { status: "CHECKOUT_ERROR" } }).catch(() => undefined);
    return { error: error instanceof Error ? error.message : "Unable to start Safepay checkout. Please try again." };
  }
}

export default function BillingPage() {
  const { plans: availablePlans, initial } = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const [selectedPlan, setSelectedPlan] = useState(initial.plan);
  return <main style={{ minHeight: "100vh", background: "#ffffff", color: "#173354", padding: "56px 20px", fontFamily: "Inter,system-ui,sans-serif" }}>
    <div style={{ maxWidth: 900, margin: "0 auto" }}>
      <a href="/" style={{ color: "#244f83", textDecoration: "none" }}>← ProfitPilot</a>
      <h1 style={{ fontSize: 42, marginBottom: 8 }}>Choose your plan</h1>
      <p style={{ color: "#294568", fontSize: 17, fontWeight: 700 }}>Foundation $239/month · Automate $549/month</p>
      <p style={{ color: "#536985" }}>Secure recurring card payments are processed by Safepay. Your card details are entered on Safepay's hosted checkout, not stored by ProfitPilot.</p>
      {result?.error && <p role="alert" style={{ color: "#b42318" }}>{result.error}</p>}
      <Form method="post" style={{ marginTop: 28, display: "grid", gap: 18 }}>
        <label style={{ display: "grid", gap: 8 }}>First name<input name="firstName" type="text" required maxLength={80} defaultValue={initial.firstName} placeholder="First name" style={fieldStyle}/></label>
        <label style={{ display: "grid", gap: 8 }}>Last name<input name="lastName" type="text" required maxLength={80} defaultValue={initial.lastName} placeholder="Last name" style={fieldStyle}/></label>
        <label style={{ display: "grid", gap: 8 }}>Email address<input name="email" type="email" required defaultValue={initial.email} placeholder="you@company.com" style={fieldStyle}/></label>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(240px,1fr))", gap: 16 }}>
          {availablePlans.map((plan) => <label key={plan.code} style={{ display: "block", border: selectedPlan === plan.code ? "2px solid #1d5da8" : "1px solid #d8e1ed", borderRadius: 14, padding: 20, background: selectedPlan === plan.code ? "#eef5ff" : "#ffffff", color: "#173354", cursor: "pointer", userSelect: "none" }}>
            <input type="radio" name="plan" value={plan.code} required checked={selectedPlan === plan.code} onChange={() => setSelectedPlan(plan.code)} style={{ width: 20, height: 20, accentColor: "#1d5da8", cursor: "pointer"}}/>
            <h2 style={{ margin: "12px 0 8px", color: "#173354" }}>{plan.name}</h2><p style={{ color: "#294568", fontWeight: 700, margin: 0 }}>{(plan.amount / 100).toFixed(2)} USD / month</p>
            <p style={{ color: selectedPlan === plan.code ? "#1d5da8" : "#536985", fontWeight: 700, marginBottom: 0 }}>{selectedPlan === plan.code ? "✓ Selected" : "Select this plan"}</p>
          </label>)}
        </div>
        <button type="submit" style={{ padding: 16, border: 0, borderRadius: 9, background: "#173e70", color: "#ffffff", fontWeight: 800, cursor: "pointer" }}>Continue to secure card checkout →</button>
      </Form>
      <p style={{ color: "#718198", fontSize: 13, marginTop: 16 }}>Need a ProfitPilot account? <a href="/account/signup" style={{ color: "#244f83" }}>Create your account</a> · <a href="/account/login" style={{ color: "#244f83" }}>Already registered? Sign in</a></p>
      <p style={{ color: "#718198", fontSize: 12, marginTop: 24 }}>Subscriptions renew monthly until cancelled by ProfitPilot support. Contact us to request cancellation. Access is activated only after Safepay confirms the first successful payment.</p>
    </div>
  </main>;
}
const fieldStyle: CSSProperties = { padding: 13, borderRadius: 8, border: "1px solid #cbd7e6", background: "#ffffff", color: "#173354", maxWidth: 480 };
