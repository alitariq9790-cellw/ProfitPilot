import { randomUUID } from "node:crypto";
import { Form, useActionData, useLoaderData } from "react-router";
import { useState } from "react";
import type { CSSProperties } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import prisma from "../db.server";

const plans = {
  foundation: { code: "foundation", name: "Foundation", amount: 23900 },
  automate: { code: "automate", name: "Automate", amount: 54900 },
} as const;

export async function loader({ request }: LoaderFunctionArgs) {
  const params = new URL(request.url).searchParams;
  return {
    plans: Object.values(plans).map(({ code, name, amount }) => ({ code, name, amount })),
    paymentInstructions: process.env.MANUAL_PAYMENT_INSTRUCTIONS || "After submitting your request, ProfitPilot will email you the bank-transfer instructions.",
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
  const paymentReference = String(form.get("paymentReference") || "").trim();
  if (!firstName || firstName.length > 80 || !lastName || lastName.length > 80) return { error: "Enter your first and last name." };
  if (!/^\\S+@\\S+\\.\\S+$/.test(email)) return { error: "Enter a valid email address." };
  if (!Object.prototype.hasOwnProperty.call(plans, planCode)) return { error: "Choose a valid plan." };
  if (paymentReference.length > 160) return { error: "Payment reference must be 160 characters or fewer." };
  const plan = plans[planCode as keyof typeof plans];
  const reference = `pp_${randomUUID()}`;
  try {
    await prisma.billingSubscription.create({
      data: {
        reference, firstName, lastName, customerEmail: email, planCode: plan.code,
        status: "PAYMENT_REVIEW",
        ...(paymentReference ? { paymentReference, paymentSubmittedAt: new Date() } : {}),
      },
    });
    return { success: true, reference, message: "Your subscription request has been received. ProfitPilot will review your payment and email you when access is activated." };
  } catch (error) {
    console.error("Manual subscription request failed", error);
    return { error: "We could not submit your request. Please try again or contact support." };
  }
}

export default function BillingPage() {
  const { plans: availablePlans, paymentInstructions, initial } = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const [selectedPlan, setSelectedPlan] = useState(initial.plan);
  return <main style={{ minHeight: "100vh", background: "#ffffff", color: "#173354", padding: "56px 20px", fontFamily: "Inter,system-ui,sans-serif" }}>
    <div style={{ maxWidth: 900, margin: "0 auto" }}>
      <a href="/" style={{ color: "#244f83", textDecoration: "none" }}>← ProfitPilot</a>
      <h1 style={{ fontSize: 42, marginBottom: 8 }}>Choose your plan</h1>
      <p style={{ color: "#294568", fontSize: 17, fontWeight: 700 }}>Foundation $239/month · Automate $549/month</p>
      <p style={{ color: "#536985" }}>ProfitPilot uses manual payment approval. No card is charged automatically and no recurring card details are stored.</p>
      <div role="note" style={{ padding: 16, border: "1px solid #d6e1ef", borderRadius: 10, color: "#294568", background: "#f3f6fb", whiteSpace: "pre-wrap" }}>
        <strong>How payment works</strong><p style={{ marginBottom: 0 }}>{paymentInstructions}</p>
        <p style={{ marginBottom: 0 }}>Submit your plan request below. If you have already transferred payment, include your bank transaction reference. Your account is activated only after manual verification.</p>
      </div>
      {result?.error && <p role="alert" style={{ color: "#b42318" }}>{result.error}</p>}
      {result?.success && <div role="status" style={{ padding: 16, marginTop: 18, border: "1px solid #b7dfce", borderRadius: 10, background: "#f0faf5", color: "#145c42" }}><strong>Request submitted</strong><p>{result.message}</p><small>Request reference: {result.reference}</small></div>}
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
        <label style={{ display: "grid", gap: 8 }}>Bank transaction reference (optional)<input name="paymentReference" maxLength={160} placeholder="Enter your transfer/reference number" style={fieldStyle}/></label>
        <button type="submit" style={{ padding: 16, border: 0, borderRadius: 9, background: "#173e70", color: "#ffffff", fontWeight: 800, cursor: "pointer" }}>Submit subscription request →</button>
      </Form>
      <p style={{ color: "#718198", fontSize: 13, marginTop: 16 }}>Need a ProfitPilot account? <a href="/account/signup" style={{ color: "#244f83" }}>Create your account</a> · <a href="/account/login" style={{ color: "#244f83" }}>Already registered? Sign in</a></p>
      <p style={{ color: "#718198", fontSize: 12, marginTop: 24 }}>Payments are reviewed manually. Subscription access is not activated until ProfitPilot confirms receipt.</p>
    </div>
  </main>;
}
const fieldStyle: CSSProperties = { padding: 13, borderRadius: 8, border: "1px solid #cbd7e6", background: "#ffffff", color: "#173354", maxWidth: 480 };
