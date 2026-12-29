import { randomUUID } from "node:crypto";
import { Form, useActionData, useLoaderData } from "react-router";
import { useState } from "react";
import type { CSSProperties } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import prisma from "../db.server";


const plans = {
  foundation: { code: "foundation", name: "Foundation", planId: process.env.SAFEPAY_FOUNDATION_PLAN_ID || "", amount: 23900 },
  automate: { code: "automate", name: "Automate", planId: process.env.SAFEPAY_AUTOMATE_PLAN_ID || "", amount: 54900 },
} as const;
function environment() { return process.env.SAFEPAY_ENV === "production" ? "production" : "sandbox"; }
function configured() {
  const amountIsValid = (amount: number) => Number.isSafeInteger(amount) && amount > 0;
  let checkoutHostIsValid = false;
  try {
    const host = new URL(process.env.SAFEPAY_CHECKOUT_HOST || "");
    checkoutHostIsValid = host.protocol === "https:" && Boolean(host.host);
  } catch { checkoutHostIsValid = false; }
  return Boolean(
    process.env.SAFEPAY_SECRET_KEY &&
    process.env.SAFEPAY_WEBHOOK_SECRET &&
    checkoutHostIsValid &&
    plans.foundation.planId &&
    plans.automate.planId &&
    amountIsValid(plans.foundation.amount) &&
    amountIsValid(plans.automate.amount)
  );
}
export async function loader({ request }: LoaderFunctionArgs) {
  const params = new URL(request.url).searchParams;
  // The public pricing page remains visible in test mode; checkout requires an explicit enable flag.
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
    return { error: "Online payments are disabled while ProfitPilot is in test mode. Checkout will open after sandbox verification." };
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
  if (!configured()) return Response.json({ error: "Billing is not configured. Add your Safepay recurring plan IDs, credentials and prices to the server environment." }, { status: 503 });

  const env = environment();
  const apiHost = env === "production" ? "https://api.getsafepay.com" : "https://sandbox.api.getsafepay.com";
  const origin = new URL(request.url).origin;
  const reference = `pp_${randomUUID()}`;
  try {
    // Persist our own correlation reference before redirecting; Safepay sends it back in subscription webhooks.
    await prisma.billingSubscription.create({ data: { reference, firstName, lastName, customerEmail: email, planCode: plan.code, safepayPlanId: plan.planId, status: "PENDING" } });
    // Safepay's documented Passport endpoint. Calling it directly avoids SDK
    // method-shape differences between installed node-core releases.
    const passportResponse = await fetch(`${apiHost}/client/passport/v1/token`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-SFPY-MERCHANT-SECRET": process.env.SAFEPAY_SECRET_KEY!,
      },
      body: "{}",
    });
    const passportPayload = await passportResponse.json().catch(() => null) as { data?: string } | null;
    if (!passportResponse.ok) {
      throw new Error(`Safepay authentication failed (HTTP ${passportResponse.status}). Check the Preview sandbox secret key.`);
    }
    const authToken = passportPayload?.data;
    if (!authToken) throw new Error("Safepay did not return a checkout authentication token.");
    const checkoutHost = process.env.SAFEPAY_CHECKOUT_HOST!;
    const checkoutUrl = new URL("/checkout/auth/login", checkoutHost);
    checkoutUrl.search = new URLSearchParams({
      plan_id: plan.planId,
      auth_token: authToken,
      env,
      redirect_url: `${origin}/billing/success?reference=${encodeURIComponent(reference)}`,
      cancel_url: `${origin}/billing?cancelled=1&reference=${encodeURIComponent(reference)}`,
      reference,
    }).toString();
    return new Response(null, { status: 302, headers: { Location: checkoutUrl.toString() } });
  } catch (error) {
    console.error("Safepay subscription checkout setup failed", error);
    await prisma.billingSubscription.updateMany({ where: { reference, status: "PENDING" }, data: { status: "CHECKOUT_ERROR" } });
    return { error: error instanceof Error ? error.message : "Unable to start subscription checkout." };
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
      <p style={{ color: "#536985" }}>Choose a monthly ProfitPilot subscription. Card details are handled by Safepay's hosted checkout, not stored by ProfitPilot.</p>
      <p style={{ color: "#536985" }}>A trial period applies. After the trial period ends, your selected plan renews automatically at the monthly price shown above.</p>
      {!paymentsEnabled && <p role="status" style={{ padding: 14, border: "1px solid #d6e1ef", borderRadius: 10, color: "#294568", background: "#f3f6fb" }}>Pricing preview is available. Payments are disabled in test mode, so no charge can be made.</p>}
      {paymentsEnabled && !isConfigured && <p role="status" style={{ padding: 14, border: "1px solid #8c6a32", borderRadius: 10, color: "#ffd995" }}>Checkout is enabled by configuration but is not ready. Add approved Safepay credentials, monthly plan IDs and matching prices before accepting payments.</p>}
      {ready && <p style={{ color: "#aeb4c7" }}>Payment environment: {paymentEnvironment === "production" ? "Live" : "Safepay sandbox"}.</p>}
      {result?.error && <p role="alert" style={{ color: "#b42318" }}>{result.error}</p>}
      <Form method="post" style={{ marginTop: 28, display: "grid", gap: 18 }}>
        <label style={{ display: "grid", gap: 8 }}>First name<input name="firstName" type="text" required maxLength={80} defaultValue={initial.firstName} placeholder="First name" style={fieldStyle}/></label>
        <label style={{ display: "grid", gap: 8 }}>Last name<input name="lastName" type="text" required maxLength={80} defaultValue={initial.lastName} placeholder="Last name" style={fieldStyle}/></label>
        <label style={{ display: "grid", gap: 8 }}>Email address<input name="email" type="email" required defaultValue={initial.email} placeholder="you@company.com" style={fieldStyle}/></label>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(240px,1fr))", gap: 16 }}>
          {availablePlans.map((plan) => <label key={plan.code} style={{ display: "block", border: selectedPlan === plan.code ? "2px solid #1d5da8" : "1px solid #d8e1ed", borderRadius: 14, padding: 20, background: selectedPlan === plan.code ? "#eef5ff" : "#ffffff", color: "#173354", boxShadow: selectedPlan === plan.code ? "0 0 0 3px rgba(29,93,168,.12)" : "0 5px 20px rgba(18,43,73,.06)", cursor: "pointer", userSelect: "none" }}>
            <input type="radio" name="plan" value={plan.code} required checked={selectedPlan === plan.code} onChange={() => setSelectedPlan(plan.code)} style={{ width: 20, height: 20, accentColor: "#1d5da8", cursor: "pointer" }}/>
            <h2 style={{ margin: "12px 0 8px", color: "#173354" }}>{plan.name}</h2><p style={{ color: "#294568", fontWeight: 700, margin: 0 }}>{plan.amount > 0 ? `${(plan.amount / 100).toFixed(2)} USD / month` : "Price to be announced"}</p>
            <p style={{ color: selectedPlan === plan.code ? "#1d5da8" : "#536985", fontWeight: 700, marginBottom: 0 }}>{selectedPlan === plan.code ? "✓ Selected" : "Select this plan"}</p>
          </label>)}
        </div>
        <button type="submit" style={{ padding: 16, border: 0, borderRadius: 9, background: "#173e70", color: "#ffffff", fontWeight: 800, cursor: "pointer" }}>{ready ? "Continue to secure recurring card checkout →" : "Continue (test mode — no charge) →"}</button>
      </Form>
      <p style={{ color: "#aeb4c7", fontSize: 13, marginTop: 16 }}>Need a ProfitPilot account? <a href="/account/signup" style={{ color: "#b6a9ff" }}>Create your account</a> · <a href="/account/login" style={{ color: "#b6a9ff" }}>Already registered? Sign in</a></p><p style={{ color: "#718198", fontSize: 12, marginTop: 24 }}>Checkout provider: Safepay. ProfitPilot never stores card numbers or CVV. Subscription activation and renewal status are confirmed by signed Safepay webhooks—not by the browser redirect.</p>
    </div>
  </main>;
}
const fieldStyle: CSSProperties = { padding: 13, borderRadius: 8, border: "1px solid #cbd7e6", background: "#ffffff", color: "#173354", maxWidth: 480 };
