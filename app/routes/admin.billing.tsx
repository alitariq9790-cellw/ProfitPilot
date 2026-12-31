import { createHmac, timingSafeEqual } from "node:crypto";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Form, useActionData, useLoaderData } from "react-router";
import prisma from "../db.server";
import { Safepay } from "@sfpy/node-sdk";

const cookieName = "pp_manual_billing_admin";
const sessionHours = 8;
function secret() { return process.env.MANUAL_BILLING_ADMIN_SECRET || ""; }
function signature(value: string) { return createHmac("sha256", secret()).update(value).digest("hex"); }
function validCookie(request: Request) {
  if (!secret()) return false;
  const raw = request.headers.get("Cookie") || "";
  const match = raw.split(";").map(v => v.trim()).find(v => v.startsWith(cookieName + "="));
  if (!match) return false;
  try {
    const token = decodeURIComponent(match.slice(cookieName.length + 1));
    const [value, timestampText, supplied] = token.split(".");
    const timestamp = Number(timestampText);
    if (value !== "admin" || !Number.isFinite(timestamp) || !supplied || Date.now() - timestamp > sessionHours * 3600000 || timestamp > Date.now() + 60000) return false;
    const expected = Buffer.from(signature(value + "." + timestampText), "hex");
    const actual = Buffer.from(supplied, "hex");
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  } catch { return false; }
}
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
const plans: Record<string, { label: string; amount: number }> = {
  foundation: { label: "Foundation", amount: 239 },
  automate: { label: "Automate", amount: 549 },
};
const field = { padding: 10, border: "1px solid #cbd7e6", borderRadius: 8, background: "#fff", color: "#173354" };
const button = { padding: "10px 14px", border: 0, borderRadius: 8, background: "#173e70", color: "#fff", fontWeight: 700, cursor: "pointer" };

export async function loader({ request }: LoaderFunctionArgs) {
  if (!validCookie(request)) return { authenticated: false, subscriptions: [], paymentMode: process.env.PROFITPILOT_PAYMENT_MODE || "safepay" };
  const subscriptions = await prisma.billingSubscription.findMany({
    where: { status: { in: ["PAYMENT_REVIEW", "PENDING", "PAYMENT_FAILED", "ACTIVE", "CANCELLED", "ENDED", "CHECKOUT_ERROR"] } },
    orderBy: { createdAt: "desc" },
    take: 200,
    select: { id: true, reference: true, customerEmail: true, firstName: true, lastName: true, planCode: true, status: true, paymentReference: true, paymentSubmittedAt: true, activatedAt: true, cancelledAt: true, manualExpiresAt: true, createdAt: true, adminNotes: true, safepaySubscriptionId: true },
  });
  return { authenticated: true, subscriptions, paymentMode: process.env.PROFITPILOT_PAYMENT_MODE || "safepay" };
}

export async function action({ request }: ActionFunctionArgs) {
  const form = await request.formData();
  const intent = String(form.get("intent") || "");
  if (intent === "login") {
    if (!secret()) return { error: "Set MANUAL_BILLING_ADMIN_SECRET in the Preview environment first." };
    const password = String(form.get("password") || "");
    const expected = Buffer.from(secret());
    const supplied = Buffer.from(password);
    if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) return { error: "Incorrect admin password." };
    const timestamp = String(Date.now());
    const token = `admin.${timestamp}.${signature("admin." + timestamp)}`;
    return new Response(null, { status: 303, headers: { "Set-Cookie": `${cookieName}=${encodeURIComponent(token)}; HttpOnly; Secure; SameSite=Strict; Path=/admin/billing; Max-Age=${sessionHours * 3600}`, Location: "/admin/billing" } });
  }
  if (intent === "logout") return new Response(null, { status: 303, headers: { "Set-Cookie": `${cookieName}=; HttpOnly; Secure; SameSite=Strict; Path=/admin/billing; Max-Age=0`, Location: "/admin/billing" } });
  if (!validCookie(request)) return new Response("Admin sign-in required.", { status: 401 });

  const id = String(form.get("id") || "");
  const record = await prisma.billingSubscription.findUnique({ where: { id } });
  if (!record) return { error: "Subscription request not found." };

  if (intent === "activate") {
    if (!["PENDING", "PAYMENT_REVIEW"].includes(record.status)) return { error: "Only pending payment requests can be manually activated." };
    const paymentReference = String(form.get("paymentReference") || record.paymentReference || "").trim().slice(0, 120);
    const verificationNote = String(form.get("verificationNote") || "").trim().slice(0, 500);
    if (paymentReference.length < 4) return { error: "Enter the bank or payment transaction reference after verifying cleared funds." };
    if (String(form.get("verified") || "") !== "yes") return { error: "Confirm that the funds have cleared before activation." };
    const days = Number(form.get("days") || 30);
    if (!Number.isInteger(days) || days < 1 || days > 366) return { error: "Access duration must be between 1 and 366 days." };
    const expires = new Date(Date.now() + days * 86400000);
    const audit = `Manual payment approved by administrator at ${new Date().toISOString()}; payment reference: ${paymentReference}. ${verificationNote}`;
    const notes = [record.adminNotes, audit].filter(Boolean).join("\\n");
    const updated = await prisma.billingSubscription.updateMany({
      where: { id, status: record.status },
      data: { status: "ACTIVE", paymentReference, paymentSubmittedAt: record.paymentSubmittedAt || new Date(), activatedAt: new Date(), cancelledAt: null, manualExpiresAt: expires, adminNotes: notes },
    });
    if (updated.count !== 1) return { error: "This request changed before activation. Refresh and review it again." };
    return { success: `Manually verified payment and activated ${record.customerEmail} for ${days} days. This does not create automatic recurring billing.` };
  }

  if (intent === "reject") {
    if (record.status !== "PAYMENT_REVIEW") return { error: "Only bank transfers awaiting review can be rejected." };
    await prisma.billingSubscription.update({ where: { id }, data: { status: "PAYMENT_FAILED", adminNotes: "Bank transfer not verified. Customer should contact ProfitPilot support." } });
    return { success: `Marked ${record.customerEmail}'s transfer as not verified.` };
  }

  if (intent === "cancel") {
    if (record.safepaySubscriptionId) {
      try { await getSafepayClient().subscription.cancel(record.safepaySubscriptionId); }
      catch (error) {
        console.error("Safepay cancellation failed", error);
        return { error: "Safepay could not cancel recurring billing. No ProfitPilot access changes were made." };
      }
    }
    await prisma.billingSubscription.update({ where: { id }, data: { status: "CANCELLED", cancelledAt: new Date() } });
    return { success: `Cancelled ProfitPilot access for ${record.customerEmail}.` };
  }
  return { error: "Unknown admin action." };
}

export default function ManualBillingAdmin() {
  const data = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  return <main style={{ minHeight: "100vh", padding: 32, background: "#f5f8fc", color: "#173354", fontFamily: "Inter,system-ui,sans-serif" }}>
    <div style={{ maxWidth: 1120, margin: "0 auto" }}>
      <a href="/" style={{ color: "#244f83" }}>← ProfitPilot</a>
      <h1>ProfitPilot payment administration</h1>
      {result?.error && <p role="alert" style={{ color: "#b42318" }}>{result.error}</p>}
      {result?.success && <p role="status" style={{ color: "#14734f" }}>{result.success}</p>}
      {!data.authenticated ? <section style={{ maxWidth: 440, padding: 24, background: "#fff", border: "1px solid #d8e1ed", borderRadius: 12 }}>
        <h2>Administrator sign in</h2>
        <Form method="post" style={{ display: "grid", gap: 12 }}>
          <input type="hidden" name="intent" value="login"/>
          <label>Admin password<input type="password" name="password" required autoComplete="current-password" style={field}/></label>
          <button style={button}>Sign in</button>
        </Form>
      </section> : <>
        <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
          <p>Mode: <strong>{data.paymentMode === "manual_bank" ? "Manual bank transfer" : "Safepay"}</strong>. For any manual approval, independently verify cleared funds and record the transaction reference before activating access.</p>
          <Form method="post"><input type="hidden" name="intent" value="logout"/><button style={{ ...button, background: "#52677f" }}>Sign out</button></Form>
        </div>
        <div style={{ display: "grid", gap: 14 }}>
          {data.subscriptions.map(s => {
            const plan = plans[s.planCode.toLowerCase()];
            return <section key={s.id} style={{ padding: 18, background: "#fff", border: "1px solid #d8e1ed", borderRadius: 12 }}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
                <strong>{s.firstName || ""} {s.lastName || ""} · {s.customerEmail}</strong><strong>{s.status}</strong>
              </div>
              <p><strong>{plan?.label || s.planCode}</strong> · ${plan?.amount ?? "—"} USD / month · Request: {s.reference}</p>
              <p>Created: {new Date(s.createdAt).toLocaleString()} · Transfer submitted: {s.paymentSubmittedAt ? new Date(s.paymentSubmittedAt).toLocaleString() : "Not submitted"}</p>
              <p>Customer bank reference: <strong>{s.paymentReference || "Not provided"}</strong></p>
              <p>Access expiry: {s.manualExpiresAt ? new Date(s.manualExpiresAt).toLocaleString() : "Not set"}</p>
              {s.adminNotes && <p>Admin note: {s.adminNotes}</p>}
              <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
                {["PAYMENT_REVIEW", "PENDING"].includes(s.status) && <Form method="post" style={{ display: "grid", gap: 9, minWidth: 260 }}>
                  <input type="hidden" name="id" value={s.id}/><input type="hidden" name="intent" value="activate"/>
                  {!s.paymentReference && <label>Payment / bank transaction reference<input name="paymentReference" required minLength={4} maxLength={120} placeholder="Enter verified transaction reference" style={field}/></label>}
                  <label>Access duration
                    <select name="days" defaultValue="30" style={field}><option value="30">30 days</option><option value="90">90 days</option><option value="180">180 days</option><option value="365">365 days</option></select>
                  </label>
                  <label>Verification note (optional)<input name="verificationNote" maxLength={500} placeholder="Receipt, transfer date, amount, etc." style={field}/></label>
                  <label style={{ display: "flex", gap: 8, alignItems: "center" }}><input type="checkbox" name="verified" value="yes" required/> I verified the full payment has cleared.</label>
                  <button style={button}>Approve payment & activate</button>
                </Form>}
                {s.status === "PAYMENT_REVIEW" && <Form method="post"><input type="hidden" name="id" value={s.id}/><input type="hidden" name="intent" value="reject"/><button style={{ ...button, background: "#8b2635" }}>Reject transfer</button></Form>}
                {["ACTIVE", "TRIALING", "PENDING", "PAYMENT_FAILED"].includes(s.status) && <Form method="post"><input type="hidden" name="id" value={s.id}/><input type="hidden" name="intent" value="cancel"/><button style={{ ...button, background: "#8b2635" }}>Cancel access</button></Form>}
              </div>
            </section>;
          })}
          {data.subscriptions.length === 0 && <p>No payment requests yet.</p>}
        </div>
      </>}
    </div>
  </main>;
}
