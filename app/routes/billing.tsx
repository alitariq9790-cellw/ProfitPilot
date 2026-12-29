import { randomUUID } from "node:crypto";
import { Form, useActionData, useLoaderData } from "react-router";
import { useState } from "react";
import type { CSSProperties } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import prisma from "../db.server";

const plans = {
  foundation: { code: "foundation", name: "Foundation", productId: process.env.CREEM_FOUNDATION_PRODUCT_ID || "", amount: 23900 },
  automate: { code: "automate", name: "Automate", productId: process.env.CREEM_AUTOMATE_PRODUCT_ID || "", amount: 54900 },
} as const;
function environment() { return process.env.CREEM_MODE === "prod" ? "production" : "test"; }
function configured() {
  return Boolean(
    process.env.CREEM_API_KEY &&
    process.env.CREEM_WEBHOOK_SECRET &&
    plans.foundation.productId &&
    plans.automate.productId
  );
}
export async function loader({ request }: LoaderFunctionArgs) {
  const params = new URL(request.url).searchParams;
  return {
    plans: Object.values(plans).map(({ code, name, amount }) => ({ code, name, amount })),
    configured: configured(),
    paymentsEnabled: process.env.PAYMENTS_ENABLED === "true",
    currency: "USD",
    environment: environment(),
    initial: {
      firstName: params.get("firstName") || "",
      lastName: params.get("lastName") || "",
      email: params.get("email") || "",
      plan: params.get("plan") === "automate" ? "automate" : "foundation",
    },
  };
}
export async function action({ request }: ActionFunctionArgs) {
  if (process.env.PAYMENTS_ENABLED !== "true") {
    return { error: "Online payments are disabled while ProfitPilot is in test mode. No charge can be made." };
  }
  const form = await request.formData();
  const firstName = String(form.get("firstName") || "").trim();
  const lastName = String(form.get("lastName") || "").trim();
  const email = String(form.get("email") || "").trim().toLowerCase();
  const planCode = String(form.get("plan") || "");
  if (!firstName || firstName.length > 80 || !lastName || lastName.length > 80) return { error: "Enter your first and last name." };
  if (!/^\S+@\S+\.\S+$/.test(email)) return { error: "Enter a valid email address." };
  if (!Object.prototype.hasOwnProperty.call(plans, planCode)) return { error: "Choose a valid plan." };
  const plan = plans[planCode as keyof typeof plans];
  if (!configured()) return Response.json({ error: "Creem billing is not configured. Add the Creem API key, webhook secret and both recurring product IDs to the Preview environment." }, { status: 503 });

  const apiHost = environment() === "production" ? "https://api.creem.io" : "https://test-api.creem.io";
  const origin = new URL(request.url).origin;
  const reference = `pp_${randomUUID()}`;
  try {
    await prisma.billingSubscription.create({
      data: {
        reference,
        firstName,
        lastName,
        customerEmail: email,
        planCode: plan.code,
        creemProductId: plan.productId,
        status: "PENDING",
      },
    });
    const checkoutResponse = await fetch(`${apiHost}/v1/checkouts`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": process.env.CREEM_API_KEY!,
      },
      body: JSON.stringify({
        product_id: plan.productId,
        request_id: reference,
        customer: { email },
        success_url: `${origin}/billing/success?reference=${encodeURIComponent(reference)}`,
        metadata: { reference, planCode: plan.code, firstName, lastName },
      }),
    });
    const checkoutPayload = await checkoutResponse.json().catch(() => null) as { checkout_url?: string; message?: string; error?: string } | null;
    if (!checkoutResponse.ok) {
      throw new Error(checkoutPayload?.message || checkoutPayload?.error || `Creem checkout request failed (HTTP ${checkoutResponse.status}). Check the Preview test API key and product IDs.`);
    }
    if (!checkoutPayload?.checkout_url) throw new Error("Creem did not return a hosted checkout URL.");
    return new Response(null, { status: 302, headers: { Location: checkoutPayload.checkout_url } });
  } catch (error) {
    console.error("Creem subscription checkout setup failed", error);
    await prisma.billingSubscription.updateMany({ where: { reference, status: "PENDING" }, data: { status: "CHECKOUT_ERROR" } });
    return { error: error instanceof Error ? error.message : "Unable to start Creem checkout." };
  }
}
export default function BillingPage() {
  const { plans: availablePlans, configured: isConfigured, paymentsEnabled, environment: paymentEnvironment, initial } = useLoaderData<typeof loader>();
  const ready = isConfigured && paymentsEnabled;
  const result = useActionData<typeof action>();
  const [selectedPlan, setSelectedPlan] = useState(initial.plan);
  return <main style={{ minHeight: "100vh", background: "#ffffff", color: "#173354", padding: "56px 20px", fontFamily: "Inter,system-ui,sans-serif" }}>
    <div style={{ maxWidth: 900, margin: "0 auto" }}>
      <a href="/" style={{ color: "#244f83", textDecoration: "none" }}>← ProfitPilot</a>
      <h1 style={{ fontSize: 42, marginBottom: 8 }}>Choose your plan</h1><p style={{ color: "#294568", fontSize: 17, fontWeight: 700 }}>Foundation $239/month · Automate $549/month</p>
      <p style={{ color: "#536985" }}>Choose a monthly ProfitPilot subscription. Card details are handled by Creem's secure hosted checkout, not stored by ProfitPilot.</p>
      <p style={{ color: "#536985" }}>If a trial applies, Creem displays the exact trial duration, first charge date and recurring amount before you confirm payment. Your subscription renews automatically unless canceled.</p>
      {!paymentsEnabled && <p role="status" style={{ padding: 14, border: "1px solid #d6e1ef", borderRadius: 10, color: "#294568", background: "#f3f6fb" }}>Pricing preview is available. Payments are disabled in test mode, so no charge can be made.</p>}
      {paymentsEnabled && !isConfigured && <p role="status" style={{ padding: 14, border: "1px solid #8c6a32", borderRadius: 10, color: "#294568", background: "#fff8e8" }}>Creem checkout is not ready. Add the approved Creem API key, webhook secret and monthly product IDs before accepting payments.</p>}
      {ready && <p style={{ color: "#536985" }}>Payment environment: {paymentEnvironment === "production" ? "Live" : "Creem Test Mode"}.</p>}
      {result?.error && <p role="alert" style={{ color: "#b42318" }}>{result.error}</p>}
      <Form method="post" style={{ marginTop: 28, display: "grid", gap: 18 }}>
        <label style={{ display: "grid", gap: 8 }}>First name<input name="firstName" type="text" required maxLength={80} defaultValue={initial.firstName} placeholder="First name" style={fieldStyle}/></label>
        <label style={{ display: "grid", gap: 8 }}>Last name<input name="lastName" type="text" required maxLength={80} defaultValue={initial.lastName} placeholder="Last name" style={fieldStyle}/></label>
        <label style={{ display: "grid", gap: 8 }}>Email address<input name="email" type="email" required defaultValue={initial.email} placeholder="you@company.com" style={fieldStyle}/></label>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(240px,1fr))", gap: 16 }}>
          {availablePlans.map((plan) => <label key={plan.code} style={{ display: "block", border: selectedPlan === plan.code ? "2px solid #1d5da8" : "1px solid #d8e1ed", borderRadius: 14, padding: 20, background: selectedPlan === plan.code ? "#eef5ff" : "#ffffff", color: "#173354", boxShadow: selectedPlan === plan.code ? "0 0 0 3px rgba(29,93,168,.12)" : "0 5px 20px rgba(18,43,73,.06)", cursor: "pointer", userSelect: "none" }}>
            <input type="radio" name="plan" value={plan.code} required checked={selectedPlan === plan.code} onChange={() => setSelectedPlan(plan.code)} style={{ width: 20, height: 20, accentColor: "#1d5da8", cursor: "pointer"}}/>
            <h2 style={{ margin: "12px 0 8px", color: "#173354" }}>{plan.name}</h2><p style={{ color: "#294568", fontWeight: 700, margin: 0 }}>{plan.amount > 0 ? `${(plan.amount / 100).toFixed(2)} USD / month` : "Price to be announced"}</p>
            <p style={{ color: selectedPlan === plan.code ? "#1d5da8" : "#536985", fontWeight: 700, marginBottom: 0 }}>{selectedPlan === plan.code ? "✓ Selected" : "Select this plan"}</p>
          </label>)}
        </div>
        <button type="submit" style={{ padding: 16, border: 0, borderRadius: 9, background: "#173e70", color: "#ffffff", fontWeight: 800, cursor: "pointer" }}>{ready ? "Continue to secure recurring checkout →" : "Continue (test mode — no charge) →"}</button>
      </Form>
      <p style={{ color: "#718198", fontSize: 13, marginTop: 16 }}>Need a ProfitPilot account? <a href="/account/signup" style={{ color: "#244f83" }}>Create your account</a> · <a href="/account/login" style={{ color: "#244f83" }}>Already registered? Sign in</a></p>
      <p style={{ color: "#718198", fontSize: 12, marginTop: 24 }}>Checkout provider: Creem. ProfitPilot never stores card numbers or CVV. Subscription access is activated only by a verified Creem webhook.</p>
    </div>
  </main>;
}
const fieldStyle: CSSProperties = { padding: 13, borderRadius: 8, border: "1px solid #cbd7e6", background: "#ffffff", color: "#173354", maxWidth: 480 };
