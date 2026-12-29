import { createHmac, timingSafeEqual } from "node:crypto";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Form, useActionData, useLoaderData } from "react-router";
import prisma from "../db.server";
import { Safepay } from "@sfpy/node-sdk";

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

const cookieName = "pp_manual_billing_admin";
function secret() { return process.env.MANUAL_BILLING_ADMIN_SECRET || ""; }
function signature(value: string) { return createHmac("sha256", secret()).update(value).digest("hex"); }
function validCookie(request: Request) {
  if (!secret()) return false;
  const raw = request.headers.get("Cookie") || "";
  const match = raw.split(";").map(v => v.trim()).find(v => v.startsWith(cookieName + "="));
  if (!match) return false;
  const token = decodeURIComponent(match.slice(cookieName.length + 1));
  const [value, supplied] = token.split(".");
  if (value !== "admin" || !supplied) return false;
  const expected = Buffer.from(signature(value), "hex");
  const actual = Buffer.from(supplied, "hex");
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
function unauthorized() { return new Response("Admin sign-in required.", { status: 401 }); }

export async function loader({ request }: LoaderFunctionArgs) {
  if (!validCookie(request)) return { authenticated: false, subscriptions: [] };
  const subscriptions = await prisma.billingSubscription.findMany({
    where: { status: { in: ["PAYMENT_REVIEW", "PENDING", "ACTIVE", "TRIALING", "CANCELLED", "ENDED"] } },
    orderBy: { createdAt: "desc" },
    take: 200,
    select: { id: true, reference: true, customerEmail: true, firstName: true, lastName: true, planCode: true, status: true, paymentReference: true, paymentSubmittedAt: true, activatedAt: true, cancelledAt: true, manualExpiresAt: true, createdAt: true },
  });
  return { authenticated: true, subscriptions };
}

export async function action({ request }: ActionFunctionArgs) {
  const form = await request.formData();
  if (String(form.get("intent") || "") === "login") {
    if (!secret()) return { error: "Set MANUAL_BILLING_ADMIN_SECRET in the Preview environment first." };
    const password = String(form.get("password") || "");
    const expected = Buffer.from(secret());
    const supplied = Buffer.from(password);
    if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) return { error: "Incorrect admin password." };
    return new Response(null, { status: 303, headers: { "Set-Cookie": `${cookieName}=admin.${signature("admin")}; HttpOnly; Secure; SameSite=Strict; Path=/admin/billing; Max-Age=28800`, Location: "/admin/billing" } });
  }
  if (!validCookie(request)) return unauthorized();
  const id = String(form.get("id") || "");
  const intent = String(form.get("intent") || "");
  const record = await prisma.billingSubscription.findUnique({ where: { id } });
  if (!record) return { error: "Subscription request not found." };
  if (intent === "activate") {
    const days = Number(form.get("days") || 30);
    if (!Number.isInteger(days) || days < 1 || days > 366) return { error: "Access duration must be between 1 and 366 days." };
    const expires = new Date(Date.now() + days * 86400000);
    await prisma.billingSubscription.update({ where: { id }, data: { status: "ACTIVE", activatedAt: new Date(), cancelledAt: null, manualExpiresAt: expires } });
    return { success: `Activated ${record.customerEmail} for ${days} days.` };
  }
  if (intent === "cancel") {
    if (record.safepaySubscriptionId) {
      try {
        await getSafepayClient().subscription.cancel(record.safepaySubscriptionId);
      } catch (error) {
        console.error("Safepay cancellation failed", error);
        return { error: "Safepay could not cancel recurring billing. No ProfitPilot access changes were made. Please retry or cancel this subscription in the Safepay merchant dashboard." };
      }
    }
    await prisma.billingSubscription.update({
      where: { id },
      data: { status: "CANCELLED", cancelledAt: new Date() },
    });
    return { success: `Cancelled recurring billing and ProfitPilot access for ${record.customerEmail}.` };
  }
  return { error: "Unknown admin action." };
}

export default function ManualBillingAdmin() {
  const data = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  return <main style={{ minHeight: "100vh", padding: 32, background: "#f5f8fc", color: "#173354", fontFamily: "Inter,system-ui,sans-serif" }}>
    <div style={{ maxWidth: 1100, margin: "0 auto" }}>
      <a href="/" style={{ color: "#244f83" }}>← ProfitPilot</a>
      <h1>Safepay subscription administration</h1>
      {result?.error && <p role="alert" style={{ color: "#b42318" }}>{result.error}</p>}
      {result?.success && <p role="status" style={{ color: "#14734f" }}>{result.success}</p>}
      {!data.authenticated ? <section style={{ maxWidth: 420, padding: 24, background: "#fff", border: "1px solid #d8e1ed", borderRadius: 12 }}>
        <h2>Admin sign in</h2>
        <Form method="post" style={{ display: "grid", gap: 12 }}>
          <input type="hidden" name="intent" value="login"/>
          <label>Admin password<input type="password" name="password" required autoComplete="current-password" style={field}/></label>
          <button style={button}>Sign in</button>
        </Form>
      </section> : <>
        <p>Review Safepay subscription status. Successful first payments activate access through verified webhooks. Only this admin panel can cancel recurring billing.</p>
        <div style={{ display: "grid", gap: 14 }}>
          {data.subscriptions.map(s => <section key={s.id} style={{ padding: 18, background: "#fff", border: "1px solid #d8e1ed", borderRadius: 12 }}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
              <strong>{s.firstName || ""} {s.lastName || ""} · {s.customerEmail}</strong><strong>{s.status}</strong>
            </div>
            <p>{s.planCode.toUpperCase()} · Reference: {s.reference}</p>
            <p>Safepay subscription reference: {s.reference} · Requested: {new Date(s.createdAt).toLocaleString()}</p>
            <p>Access expiry: {s.manualExpiresAt ? new Date(s.manualExpiresAt).toLocaleString() : "Not set"}</p>
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
              <Form method="post" style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <input type="hidden" name="id" value={s.id}/><input type="hidden" name="intent" value="activate"/>
                <select name="days" defaultValue="30" style={field}><option value="30">30 days</option><option value="90">90 days</option><option value="180">180 days</option><option value="365">365 days</option></select>
                <button style={button}>Verify & activate</button>
              </Form>
              <Form method="post"><input type="hidden" name="id" value={s.id}/><input type="hidden" name="intent" value="cancel"/><button style={{ ...button, background: "#8b2635" }}>Cancel access</button></Form>
            </div>
          </section>)}
          {data.subscriptions.length === 0 && <p>No subscription requests yet.</p>}
        </div>
      </>}
    </div>
  </main>;
}
const field = { padding: 11, border: "1px solid #cbd7e6", borderRadius: 8, background: "#fff", color: "#173354" };
const button = { padding: "11px 16px", border: 0, borderRadius: 8, background: "#173e70", color: "#fff", fontWeight: 700, cursor: "pointer" };
