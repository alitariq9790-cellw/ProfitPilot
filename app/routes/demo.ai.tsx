import { createHmac, timingSafeEqual } from "node:crypto";
import type { ActionFunctionArgs, LoaderFunctionArgs, MetaFunction } from "react-router";
import { Form, Link, useActionData, useLoaderData } from "react-router";
import styles from "./demo/styles.module.css";

const COOKIE = "profitpilot_demo";
type DemoSession = { account: "foundation" | "automate"; exp: number };

function digest(value: string) {
  return createHmac("sha256", "profitpilot-demo-credential-check").update(value).digest();
}
function safeEqual(left: string, right: string) {
  return timingSafeEqual(digest(left), digest(right));
}
function sign(value: string, secret: string) {
  return createHmac("sha256", secret).update(value).digest("base64url");
}
function readDemoSession(request: Request): DemoSession | null {
  const secret = process.env.DEMO_SESSION_SECRET;
  if (!secret || secret.length < 32) return null;
  const raw = request.headers.get("Cookie")?.split(";").map((part) => part.trim()).find((part) => part.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
  if (!raw) return null;
  const [payload, signature] = raw.split(".");
  if (!payload || !signature || !safeEqual(sign(payload, secret), signature)) return null;
  try {
    const session = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as DemoSession;
    if (!["foundation", "automate"].includes(session.account) || !Number.isFinite(session.exp) || session.exp <= Date.now()) return null;
    return session;
  } catch {
    return null;
  }
}

export const meta: MetaFunction = () => [{ title: "ProfitPilot Gemini Demo" }];

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const session = readDemoSession(request);
  if (!session) throw new Response("Sign in to the ProfitPilot demo first.", { status: 401 });
  return {
    plan: session.account === "automate" ? "Automate" : "Foundation",
    configured: Boolean(process.env.GEMINI_API_KEY),
    model: process.env.GEMINI_MODEL || "gemini-3.5-flash-lite",
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  if (!readDemoSession(request)) throw new Response("Demo session expired. Sign in again.", { status: 401 });
  const form = await request.formData();
  const question = String(form.get("question") ?? "").trim().slice(0, 500);
  if (!question) return { ok: false as const, message: "Enter a question for Gemini." };
  const apiKey = process.env.GEMINI_API_KEY;
  const model = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
  if (!apiKey) return { ok: false as const, message: "Gemini is not configured on this Preview deployment. Add GEMINI_API_KEY to the test branch's Preview environment and redeploy." };

  const sampleStore = {
    dataNotice: "All figures below are fictional demo data, not a real Shopify store.",
    currency: "USD",
    reportingPeriod: "Illustrative last 30 days",
    netSales: 84290,
    orders: 1246,
    productCosts: 29480,
    marketingSpend: 18420,
    marketingChannels: [
      { channel: "Meta Ads", spend: 9840, attributedSales: 31420, reportedRoas: 3.19 },
      { channel: "Google Ads", spend: 5620, attributedSales: 22180, reportedRoas: 3.95 },
      { channel: "TikTok Ads", spend: 2960, attributedSales: 10740, reportedRoas: 3.63 },
    ],
    shippingFeesAndRefunds: 10220,
    estimatedContributionProfit: 26170,
    estimatedContributionMarginPercent: 31.1,
    inventoryAlerts: [
      { product: "Travel Bottle 750ml", stockOnHand: 42, estimatedDaysCover: 6, suggestedReorderUnits: 120 },
      { product: "Organizer Set", stockOnHand: 68, estimatedDaysCover: 11 },
    ],
    customerSignals: { firstTimeOrders: 752, returningOrders: 494, repeatPurchaseRatePercent: 28.6 },
    dataLimitations: [
      "Sample metrics are illustrative and are not connected to Shopify, Meta or Google.",
      "Profit excludes unrecorded overhead and tax.",
      "Channel-attributed sales are not incremental revenue and must not be added to Shopify net sales.",
      "Some fulfillment and payment costs are estimates.",
    ],
  };

  try {
    const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: "POST",
      signal: AbortSignal.timeout(30000),
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: "You are ProfitPilot's ecommerce growth analyst. Analyze only the supplied fictional demo data. Clearly label it as sample data. Separate observed values from hypotheses. Do not invent data, claim causality, present ad-attributed sales as incremental, or claim to execute actions. Structure the answer: 1) diagnosis, 2) evidence and calculations, 3) three prioritized actions with risks, 4) missing data needed for a real recommendation. Be concise and practical." }] },
        contents: [{ role: "user", parts: [{ text: `Demo user question: ${question}\n\nFictional sample store data:\n${JSON.stringify(sampleStore)}` }] }],
        generationConfig: { temperature: 0.25, maxOutputTokens: 1100 },
      }),
    });
    if (!response.ok) {
      const raw = await response.text();
      let detail = "";
      try { detail = String(JSON.parse(raw)?.error?.message || "").slice(0, 220); } catch { /* ignore provider body */ }
      const hint = response.status === 401 || response.status === 403 ? " Check that the API key is valid and has Gemini API access."
        : response.status === 404 ? ` Check whether model ${model} is available to this key.`
        : response.status === 429 ? " Gemini quota or rate limit was reached."
        : " Check the Gemini API configuration and try again.";
      console.error("ProfitPilot demo Gemini request failed:", response.status, raw.slice(0, 400));
      return { ok: false as const, message: `${detail || "Gemini could not complete the request."}${hint}` };
    }
    const result = await response.json() as any;
    const answer = (result.candidates?.[0]?.content?.parts ?? []).map((part: any) => typeof part.text === "string" ? part.text : "").filter(Boolean).join("\n").trim();
    if (!answer) return { ok: false as const, message: "Gemini returned an empty answer. Please try again." };
    return { ok: true as const, answer, model };
  } catch (error) {
    console.error("ProfitPilot demo Gemini analysis failed:", error);
    return { ok: false as const, message: "The Gemini request timed out or could not connect. Please try again." };
  }
};

export default function DemoGemini() {
  const data = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  return <main className={styles.workspace}>
    <header className={styles.dashHeader}>
      <Link to="/demo" className={styles.brand}><span className={styles.mark}>P</span>profit<span>pilot</span></Link>
      <div><span className={styles.plan}>{data.plan} demo</span><Link to="/demo" className={styles.logout}>Back to dashboard</Link></div>
    </header>
    <section className={styles.dashIntro}>
      <p className={styles.eyebrow}>LIVE AI FEATURE TEST</p>
      <h1>Gemini AI Business Analyst</h1>
      <p>Ask questions about the fictional demo store and see a real response generated by Google's Gemini API.</p>
      <div className={styles.warning}>DEMO DATA ONLY · No Shopify store is connected. All sales, costs, campaigns and inventory figures are fictional.</div>
    </section>
    <section className={styles.panel} style={{ maxWidth: 900, margin: "24px auto" }}>
      <p className={styles.eyebrow}>GEMINI CONNECTION</p>
      {data.configured
        ? <p><strong>API key detected.</strong> Model: {data.model}. A successful response below confirms the live API call.</p>
        : <p><strong>Gemini is not configured.</strong> Add GEMINI_API_KEY to the Preview environment for test-mode-no-payments, then redeploy this branch.</p>}
      <Form method="post" style={{ display: "grid", gap: 14, marginTop: 22 }}>
        <label htmlFor="demo-gemini-question">Ask Gemini about this sample business</label>
        <textarea id="demo-gemini-question" name="question" rows={4} maxLength={500} required defaultValue="Why is contribution profit only 31.1% of sales, and what three actions should I prioritize to improve it?" placeholder="Ask about profit, campaigns, inventory or customer retention..." style={{ width: "100%", boxSizing: "border-box", padding: 14, border: "1px solid #cbd5e1", borderRadius: 10, font: "inherit" }} />
        <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
          <button type="submit" disabled={!data.configured} style={{ border: 0, borderRadius: 9, padding: "12px 18px", background: "#17365f", color: "#fff", fontWeight: 700, cursor: data.configured ? "pointer" : "not-allowed" }}>Ask Gemini →</button>
          <span className={styles.muted}>Uses fictional data; no external business actions are taken.</span>
        </div>
      </Form>
    </section>
    {result ? <section className={styles.panel} style={{ maxWidth: 900, margin: "24px auto", whiteSpace: "pre-wrap" }}>
      <p className={styles.eyebrow}>{result.ok ? "LIVE GEMINI RESPONSE" : "GEMINI REQUEST STATUS"}</p>
      {result.ok ? <><p><strong>✓ Gemini responded successfully · {result.model}</strong></p><div style={{ lineHeight: 1.8 }}>{result.answer}</div></> : <p role="alert">{result.message}</p>}
    </section> : null}
    <section style={{ maxWidth: 900, margin: "24px auto" }}>
      <p className={styles.muted}>Sample baseline: $84,290 net sales · $18,420 marketing spend · $26,170 estimated contribution profit · 1,246 orders. These are illustrative and not actual customer results.</p>
    </section>
    <footer className={styles.footer}>ProfitPilot demo · Gemini API calls use server-side credentials · Sample data only.</footer>
  </main>;
}