import { randomUUID } from "node:crypto";
import { Form, Outlet, redirect, useActionData, useLoaderData, useLocation } from "react-router";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import prisma from "../db.server";
import { getCustomerUser } from "../lib/customer-auth.server";
import { Safepay } from "@sfpy/node-sdk";
import { Environment } from "@sfpy/node-sdk/dist/utils";

const plans = {
  foundation: { code: "foundation", name: "Foundation", amount: 23900, envKey: "SAFEPAY_FOUNDATION_PLAN_ID" },
  automate: { code: "automate", name: "Automate", amount: 54900, envKey: "SAFEPAY_AUTOMATE_PLAN_ID" },
} as const;

function isNoPaymentBranch() {
  return process.env.VERCEL_GIT_COMMIT_REF === "test-mode-no-payments";
}

function isPaymentsEnabled() {
  return !isNoPaymentBranch() && process.env.PAYMENTS_ENABLED !== "false";
}

function isManualBankMode() {
  return !isNoPaymentBranch() && process.env.PROFITPILOT_PAYMENT_MODE === "manual_bank";
}

function getBankInstructions() {
  const bankName = process.env.PROFITPILOT_BANK_NAME || "";
  const accountTitle = process.env.PROFITPILOT_BANK_ACCOUNT_TITLE || "";
  const iban = process.env.PROFITPILOT_BANK_IBAN || "";
  const swift = process.env.PROFITPILOT_BANK_SWIFT || "";
  return { bankName, accountTitle, iban, swift, configured: Boolean(bankName && accountTitle && iban) };
}

function getSafepayClient() {
  const apiKey = process.env.SAFEPAY_SECRET_KEY;
  if (!apiKey) throw new Error("Safepay secret key is not configured.");
  return new Safepay({
    environment: process.env.SAFEPAY_ENV === "production" ? Environment.Production : Environment.Sandbox,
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
  if (user) {
    const active = await prisma.billingSubscription.findFirst({
      where: { userId: user.id, status: { in: ["ACTIVE", "TRIALING"] } },
      select: { id: true },
    });
    if (active) return redirect("/account/shopify");
  }
  const subscriptions = user ? await prisma.billingSubscription.findMany({
    where: { userId: user.id, status: { in: ["PENDING", "PAYMENT_REVIEW"] } },
    orderBy: { createdAt: "desc" },
    take: 5,
    select: { reference: true, planCode: true, status: true, paymentReference: true, paymentSubmittedAt: true, createdAt: true },
  }) : [];
  const pending = subscriptions[0];
  const requestedPlan = params.get("plan");
  const selectedPlan = pending?.planCode || (requestedPlan === "foundation" || requestedPlan === "automate" ? requestedPlan : "");
  return {
    plans: Object.values(plans).map(({ code, name, amount }) => ({ code, name, amount })),
    selectedPlan,
    customer: user ? { firstName: user.firstName, lastName: user.lastName, email: user.email } : null,
    manualBankMode: isManualBankMode(),
    paymentsEnabled: isPaymentsEnabled(),
    requestReference: params.get("request") || pending?.reference || "",
    bank: getBankInstructions(),
    subscriptions,
  };
}

export async function action({ request }: ActionFunctionArgs) {
  const user = await getCustomerUser(request);
  if (!user) return { error: "Create or sign in to your Vexomera account before checkout.", needsAccount: true };

  const form = await request.formData();
  const intent = String(form.get("intent") || "checkout");
  if (isNoPaymentBranch()) {
    return { error: "Payments are deliberately disabled on the test-mode-no-payments branch. No checkout or bank-transfer request can be started here." };
  }
  if (!isPaymentsEnabled() && intent !== "submit_transfer") {
    return { error: "Checkout is not enabled in this environment yet. Live payment setup must be completed first." };
  }

  if (intent === "submit_transfer") {
    if (!isManualBankMode()) return { error: "Manual bank transfer is not enabled." };
    const reference = String(form.get("reference") || "").trim();
    const paymentReference = String(form.get("paymentReference") || "").trim().slice(0, 120);
    if (!reference || paymentReference.length < 4) return { error: "Enter the bank transaction reference (at least 4 characters)." };
    const updated = await prisma.billingSubscription.updateMany({
      where: { reference, userId: user.id, status: "PENDING" },
      data: { paymentReference, paymentSubmittedAt: new Date(), status: "PAYMENT_REVIEW" },
    });
    if (updated.count !== 1) return { error: "This payment request was not found or has already been submitted." };
    return { success: "Your transfer reference was submitted. Vexomera will verify the payment before activating your subscription." };
  }

  const planCode = String(form.get("plan") || "");
  if (intent !== "retry_checkout" && !Object.prototype.hasOwnProperty.call(plans, planCode)) return { error: "Choose a valid plan." };
  if (intent === "retry_checkout") {
    const reference = String(form.get("reference") || "");
    const existing = await prisma.billingSubscription.findFirst({
      where: { reference, userId: user.id, status: "PENDING" },
      select: { reference: true, planCode: true, safepayPlanId: true },
    });
    if (!existing) return { error: "This payment request is no longer available. Please contact support." };
    if (isManualBankMode()) return { error: "Use the bank transfer instructions shown for this request." };
    const existingPlan = plans[existing.planCode as keyof typeof plans];
    if (!existingPlan) return { error: "The saved plan is invalid. Please contact support." };
    const existingPlanId = existing.safepayPlanId || process.env[existingPlan.envKey];
    if (!existingPlanId) return { error: "The payment plan is not configured. Please contact support." };
    try {
      const checkoutUrl = await createSafepayCheckout(existingPlanId, existing.reference, request);
      return new Response(null, { status: 303, headers: { Location: checkoutUrl } });
    } catch (error) {
      const safeError = error as { response?: { status?: number }; code?: string };
      console.error("Safepay checkout retry failed", { status: safeError.response?.status || null, code: safeError.code || null });
      return { error: "Unable to reopen secure checkout. Please try again." };
    }
  }

  const active = await prisma.billingSubscription.findFirst({
    where: { userId: user.id, status: { in: ["ACTIVE", "TRIALING"] } },
    select: { id: true },
  });
  if (active) return redirect("/account/shopify");

  const pending = await prisma.billingSubscription.findFirst({
    where: { userId: user.id, status: { in: ["PENDING", "PAYMENT_REVIEW"] } },
    orderBy: { createdAt: "desc" },
    select: { reference: true },
  });
  if (pending) return redirect(`/billing?request=${encodeURIComponent(pending.reference)}`);

  const plan = plans[planCode as keyof typeof plans];
  const reference = `pp_${randomUUID()}`;

  if (isManualBankMode()) {
    await prisma.billingSubscription.create({
      data: {
        reference,
        userId: user.id,
        firstName: user.firstName,
        lastName: user.lastName,
        customerEmail: user.email,
        planCode: plan.code,
        status: "PENDING",
        adminNotes: "Manual bank transfer requested. Verify cleared funds before activation.",
      },
    });
    return redirect(`/billing?request=${encodeURIComponent(reference)}`);
  }

  const planId = process.env[plan.envKey];
  if (!planId) return { error: `Safepay plan ID is missing. Configure ${plan.envKey} in this Preview environment.` };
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
    // Never log the raw SDK/Axios error: it contains request headers, including the merchant secret.
    const safeError = error as { response?: { status?: number }; code?: string };
    console.error("Safepay checkout initialization failed", {
      status: safeError.response?.status || null,
      code: safeError.code || null,
    });
    await prisma.billingSubscription.updateMany({ where: { reference, status: "PENDING" }, data: { status: "CHECKOUT_ERROR" } }).catch(() => undefined);
    return { error: "Unable to start Safepay checkout. Please try again." };
  }
}

export default function BillingPage() {
  const location = useLocation();
  if (location.pathname !== "/billing") return <Outlet />;
  const { plans: availablePlans, selectedPlan, customer, manualBankMode, paymentsEnabled, bank, subscriptions, requestReference } = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const selectedRequest = subscriptions.find((item) => item.reference === requestReference);
  const selectedPlanDetails = availablePlans.find((plan) => plan.code === selectedPlan);
  return <main style={{ minHeight: "100vh", background: "#ffffff", color: "#173354", padding: "56px 20px", fontFamily: "Inter,system-ui,sans-serif" }}>
    <div style={{ maxWidth: 900, margin: "0 auto" }}>
      <a href="/" style={{ color: "#244f83", textDecoration: "none" }}>← Vexomera</a>
      <h1 style={{ fontSize: 42, marginBottom: 8 }}>{selectedRequest ? "Your subscription request" : selectedPlanDetails ? "Confirm your plan" : "Choose your plan"}</h1>
      <p style={{ color: "#294568", fontSize: 17, fontWeight: 700 }}>Foundation $239/month · Automate $549/month</p><section style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(260px,1fr))",gap:16,marginTop:24}}><article style={{border:"1px solid #d8e1ed",borderRadius:14,padding:20,background:"#fff"}}><h2 style={{margin:"0 0 6px",fontSize:23}}>Foundation · $239/month</h2><p style={{color:"#536985",marginTop:0}}>Core Shopify profit visibility.</p><ul style={{paddingLeft:20,lineHeight:1.9,color:"#294568"}}><li>Shopify orders, sales and refunds</li><li>Profit Bridge and contribution margin</li><li>Product costs, shipping, fees and expenses</li><li>SKU margin and inventory visibility</li><li>Marketing spend overview</li><li>Customer and repeat-purchase reporting</li><li>CSV import and core reports</li></ul></article><article style={{border:"2px solid #315f96",borderRadius:14,padding:20,background:"#f6f9fe"}}><h2 style={{margin:"0 0 6px",fontSize:23}}>Automate · $549/month</h2><p style={{color:"#536985",marginTop:0}}>Advanced growth intelligence and guided workflows.</p><ul style={{paddingLeft:20,lineHeight:1.9,color:"#294568"}}><li>Everything in Foundation</li><li>Multi-store Shopify analytics</li><li>Advanced attribution and campaign analytics</li><li>Creative performance insights where supported</li><li>MMM and GeoLift analysis workspaces</li><li>AI insights and approval-first automations</li><li>Forecasting and reorder recommendations</li><li>Cash-flow, payout and fulfillment intelligence</li><li>Advanced customer retention and cohort analysis</li></ul></article></section><p style={{fontSize:12,lineHeight:1.6,color:"#718198",marginTop:12}}>Feature outputs depend on connected integrations, permissions, data quality and sufficient history. Modeled attribution, MMM and GeoLift are decision-support tools, not guarantees of causal lift. Connector-specific capabilities may require setup.</p>
      {!paymentsEnabled
        ? <p style={{ color: "#9a4b16", fontWeight: 700 }}>Checkout is not enabled in this environment yet. Live payment setup must be completed first; sandbox checkout will not be started.</p>
        : manualBankMode
          ? <p style={{ color: "#536985" }}>Bank transfer payment requests are reviewed manually. Your subscription starts only after Vexomera verifies that funds have cleared. This is not an automatic card-payment gateway.</p>
          : <p style={{ color: "#536985" }}>Secure recurring card payments are processed by Safepay. Your card details are entered on Safepay's hosted checkout, not stored by Vexomera.</p>}
      {customer ? <p style={{ padding: 14, borderRadius: 10, background: "#eef5ff", color: "#173354" }}>Account: <strong>{customer.firstName} {customer.lastName}</strong> · {customer.email}</p> : <p role="alert" style={{ color: "#a12b36" }}>Please <a href="/account/signup">create a Vexomera account</a> or <a href="/account/login">sign in</a> before checkout.</p>}
      {result?.error && <p role="alert" style={{ color: "#b42318" }}>{result.error} <a href="/account/signup">Create account</a></p>}
      {result?.success && <p role="status" style={{ color: "#14734f" }}>{result.success}</p>}
      {selectedRequest && <section style={{ marginTop: 24, padding: 20, border: "1px solid #d8e1ed", borderRadius: 12, background: "#f7faff" }}>
        <h2>Existing payment request</h2>
        <p>Request: <strong>{selectedRequest.reference}</strong> · Plan: <strong>{selectedRequest.planCode.toUpperCase()}</strong> · Status: <strong>{selectedRequest.status}</strong></p>
        {manualBankMode && selectedRequest.status === "PENDING" ? <>
          <h3>Bank transfer instructions</h3>
          {bank.configured ? <div style={{ lineHeight: 1.8 }}>
            <p><strong>Bank:</strong> {bank.bankName}</p><p><strong>Account title:</strong> {bank.accountTitle}</p><p><strong>IBAN:</strong> {bank.iban}</p>
            {bank.swift && <p><strong>SWIFT/BIC:</strong> {bank.swift}</p>}
          </div> : <p>Bank details have not been configured yet. Contact Vexomera support to receive verified transfer instructions. Do not transfer money to an unverified account.</p>}
          <p>Confirm the exact amount and currency with Vexomera before sending. For international transfers, intermediary-bank fees and exchange rates may apply.</p>
          <Form method="post" style={{ display: "grid", gap: 10 }}>
            <input type="hidden" name="intent" value="submit_transfer" /><input type="hidden" name="reference" value={selectedRequest.reference} />
            <label htmlFor="paymentReference">Bank transaction reference</label>
            <input id="paymentReference" name="paymentReference" required minLength={4} maxLength={120} placeholder="Enter your bank transfer reference" style={field} />
            <button type="submit" style={button}>Submit transfer reference</button>
          </Form>
        </> : !manualBankMode && selectedRequest.status === "PENDING" ? <>
          <p>Your existing request is still pending. Resume its checkout instead of creating another subscription request.</p>
          <Form method="post"><input type="hidden" name="intent" value="retry_checkout" /><input type="hidden" name="reference" value={selectedRequest.reference} /><button type="submit" disabled={!paymentsEnabled} style={{ ...button, opacity: paymentsEnabled ? 1 : 0.55 }}>Resume secure checkout →</button></Form>
        </> : <p>{selectedRequest.status === "PAYMENT_REVIEW" ? "Your payment reference has been submitted. We will activate your subscription after verifying the cleared funds." : "This payment request is being processed. You do not need to choose a plan again."}</p>}
      </section>}
      {!selectedRequest && <Form method="post" style={{ marginTop: 28, display: "grid", gap: 18 }}>
        {selectedPlanDetails ? <div style={{ border: "1px solid #b9cbe0", borderRadius: 14, padding: 20, background: "#f7faff", color: "#173354" }}>
          <span style={{ fontSize: 12, fontWeight: 800, letterSpacing: 1 }}>YOUR SELECTED PLAN</span>
          <h2 style={{ margin: "10px 0 8px" }}>{selectedPlanDetails.name}</h2>
          <p style={{ color: "#294568", fontWeight: 700, margin: 0 }}>{(selectedPlanDetails.amount / 100).toFixed(2)} USD / month</p>
          <input type="hidden" name="plan" value={selectedPlanDetails.code} />
        </div> : <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(240px,1fr))", gap: 16 }}>
          {availablePlans.map((plan) => <label key={plan.code} style={{ display: "block", border: "1px solid #d8e1ed", borderRadius: 14, padding: 20, background: "#ffffff", color: "#173354", cursor: "pointer", userSelect: "none" }}>
            <input type="radio" name="plan" value={plan.code} required style={{ width: 20, height: 20, accentColor: "#1d5da8", cursor: "pointer" }} />
            <h2 style={{ margin: "12px 0 8px", color: "#173354" }}>{plan.name}</h2><p style={{ color: "#294568", fontWeight: 700, margin: 0 }}>{(plan.amount / 100).toFixed(2)} USD / month</p>
          </label>)}
        </div>}
        <button type="submit" disabled={!customer || !paymentsEnabled} style={{ padding: 16, border: 0, borderRadius: 9, background: customer && paymentsEnabled ? "#173e70" : "#9aa9bb", color: "#ffffff", fontWeight: 800, cursor: customer && paymentsEnabled ? "pointer" : "not-allowed" }}>{manualBankMode ? "Request bank transfer instructions →" : "Continue to secure card checkout →"}</button>
      </Form>}
      {manualBankMode && subscriptions.length > 0 && <section style={{ marginTop: 28 }}>
        <h2>Recent payment requests</h2>
        {subscriptions.map((item) => <p key={item.reference}>{item.planCode.toUpperCase()} · {item.reference} · {item.status}</p>)}
      </section>}
      <p style={{ color: "#718198", fontSize: 13, marginTop: 16 }}><a href="/account/login" style={{ color: "#244f83" }}>Sign in to a different account</a></p>
      <p style={{ color: "#718198", fontSize: 12, marginTop: 24 }}>{manualBankMode ? "Bank transfers are verified manually. Access is activated only by Vexomera administration after cleared funds are confirmed. Recurring automatic card billing is not enabled in bank-transfer mode." : "Subscriptions renew monthly until cancelled by Vexomera support. Contact us to request cancellation. Access is activated only after Safepay confirms the first successful payment."}</p>
    </div>
  </main>;
}

const field = { padding: 11, border: "1px solid #cbd7e6", borderRadius: 8, background: "#fff", color: "#173354" };
const button = { padding: "11px 16px", border: 0, borderRadius: 8, background: "#173e70", color: "#fff", fontWeight: 700, cursor: "pointer" };
