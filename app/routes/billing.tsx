import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { Form, useActionData, useLoaderData } from "react-router";
import type { CSSProperties } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import prisma from "../db.server";

const require = createRequire(import.meta.url);
const Safepay = require("@sfpy/node-core");

const plans = {
  foundation: { code: "foundation", name: "Foundation", planId: process.env.SAFEPAY_FOUNDATION_PLAN_ID || "", amount: Number(process.env.BILLING_FOUNDATION_USD_CENTS || 0) },
  automate: { code: "automate", name: "Automate", planId: process.env.SAFEPAY_AUTOMATE_PLAN_ID || "", amount: Number(process.env.BILLING_AUTOMATE_USD_CENTS || 0) },
} as const;
function environment() { return process.env.SAFEPAY_ENV === "production" ? "production" : "sandbox"; }
function configured() {
  return Boolean(process.env.SAFEPAY_SECRET_KEY && process.env.SAFEPAY_WEBHOOK_SECRET && process.env.SAFEPAY_CHECKOUT_HOST && plans.foundation.planId && plans.automate.planId && plans.foundation.amount > 0 && plans.automate.amount > 0);
}
export async function loader({ request }: LoaderFunctionArgs) {
  const url = new URL(request.url);
  const plan = url.searchParams.get("plan") || "";
  const email = url.searchParams.get("email") || "";
  return { plans, configured: configured(), currency: "USD",
    selectedPlan: ["foundation", "automate"].includes(plan) ? plan : null, email };
}
export async function action({ request }: ActionFunctionArgs) {
  const form = await request.formData();
  const email = String(form.get("email") || "").trim().toLowerCase();
  const planCode = String(form.get("plan") || "");
  if (!/^\S+@\S+\.\S+$/.test(email)) return Response.json({ error: "Enter a valid email address." }, { status: 400 });
  if (!(planCode in plans)) return Response.json({ error: "Choose a valid plan." }, { status: 400 });
  const plan = plans[planCode as keyof typeof plans];
  if (!configured()) return Response.json({ error: "Billing is not configured. Add your Safepay recurring plan IDs, credentials and prices to the server environment." }, { status: 503 });

  const env = environment();
  const apiHost = env === "production" ? "https://api.getsafepay.com" : "https://sandbox.api.getsafepay.com";
  const safepay = new Safepay(process.env.SAFEPAY_SECRET_KEY, { authType: "secret", host: apiHost });
  const origin = new URL(request.url).origin;
  const reference = `pp_${randomUUID()}`;
  try {
    // Persist our own correlation reference before redirecting; Safepay sends it back in subscription webhooks.
    await prisma.billingSubscription.create({ data: { reference, customerEmail: email, planCode: plan.code, safepayPlanId: plan.planId, status: "PENDING" } });
    const passport = await safepay.auth.passport.create();
    const authToken = passport?.data || passport?.token;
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
    return Response.json({ error: error instanceof Error ? error.message : "Unable to start subscription checkout." }, { status: 502 });
  }
}
export default function BillingPage() {
  const { plans: availablePlans, configured: ready, selectedPlan, email } = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>() as { error?: string } | undefined;
  return <main style={{ minHeight: "100vh", background: "#f4f7fc", color: "#10213e", padding: "56px 20px", fontFamily: "Inter,system-ui,sans-serif" }}>
    <div style={{ maxWidth: 900, margin: "0 auto" }}>
      <a href="/" style={{ color: "#315f9f", textDecoration: "none" }}>← Vexomera</a>
      <h1 style={{ fontSize: 42, marginBottom: 8 }}>Choose your plan</h1>
      <p style={{ color: "#64748b" }}>Secure recurring card subscriptions through Safepay. Store connections come after payment confirmation and account activation.</p>
      {!ready && <p style={{ padding: 14, border: "1px solid #8c6a32", borderRadius: 10, color: "#ffd995" }}>Checkout setup is pending Safepay merchant credentials, recurring plan IDs and plan prices. Payments are not enabled yet.</p>}
      {result?.error && <p role="alert" style={{ color: "#ffaaa8" }}>{result.error}</p>}
      <Form method="post" style={{ marginTop: 28, display: "grid", gap: 18 }}>
        <label style={{ display: "grid", gap: 8 }}>Email address<input name="email" type="email" required readOnly={Boolean(email)} defaultValue={email} placeholder="you@company.com" style={fieldStyle}/></label>
        {selectedPlan ? <div style={{ border: "1px solid #cbd7e7", borderRadius: 14, padding: 20, background: "#f7faff" }}><input type="hidden" name="plan" value={selectedPlan}/><h2>{plans[selectedPlan as keyof typeof plans].name}</h2><p>{selectedPlan === "foundation" ? "$239" : "$549"} USD / month · Your selected plan</p><small>Your plan choice is saved. You will not be asked to choose again.</small></div> : <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(240px,1fr))", gap: 16 }}>
          {Object.values(availablePlans as Record<string, (typeof plans)[keyof typeof plans]>).map((plan) => <label key={plan.code} style={{ border: "1px solid #343b55", borderRadius: 14, padding: 20, background: "#ffffff", cursor: "pointer" }}>
            <input type="radio" name="plan" value={plan.code} required defaultChecked={plan.code === "foundation"}/>
            <h2>{plan.name}</h2><p style={{ color: "#64748b" }}>{plan.amount > 0 ? `$${(plan.amount / 100).toFixed(2)} USD / month` : "Monthly price to be configured"}</p>
          </label>)}
        </div>}
        <button type="submit" disabled={!ready} style={{ padding: 16, border: 0, borderRadius: 9, background: ready ? "#173b6d" : "#aab4c4", color: "#ffffff", fontWeight: 800, cursor: ready ? "pointer" : "not-allowed" }}>Continue to secure recurring card checkout →</button>
      </Form>
      <p style={{ color: "#64748b", fontSize: 12, marginTop: 24 }}>Card details are entered on Safepay's hosted checkout. ProfitPilot does not store card numbers or CVV.</p>
    </div>
  </main>;
}
const fieldStyle: CSSProperties = { padding: 13, borderRadius: 8, border: "1px solid #3b435e", background: "#ffffff", color: "#10213e", maxWidth: 480 };
