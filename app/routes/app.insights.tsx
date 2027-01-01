import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Form, useActionData, useLoaderData } from "react-router";
import { createHmac } from "node:crypto";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { getProfitSnapshot } from "../lib/profit.server";
import prisma from "../db.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const snapshot = await getProfitSnapshot(admin, session.shop);
  const shopResponse: any = await admin.graphql("#graphql query InsightsShopEmail { shop { email } }");
  const shopBody: any = await shopResponse.json();
  const shopEmail = shopBody.data?.shop?.email as string | undefined;
  const subscription = shopEmail ? await prisma.billingSubscription.findFirst({
    where: { customerEmail: shopEmail, planCode: "automate", status: "ACTIVE" },
    orderBy: { createdAt: "desc" },
  }) : null;
  return { ...snapshot, canUseAi: Boolean(subscription) };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = session.shop;
  const form = await request.formData();
  if (form.get("privacyConsent") !== "yes") return Response.json({ ok: false, error: "Please confirm that aggregated financial metrics will be sent to Google Gemini." }, { status: 400 });
  const shopResponse: any = await admin.graphql("#graphql query InsightsShopEmail { shop { email } }");
  const shopBody: any = await shopResponse.json();
  const shopEmail = shopBody.data?.shop?.email as string | undefined;
  const subscription = shopEmail ? await prisma.billingSubscription.findFirst({
    where: { customerEmail: shopEmail, planCode: "automate", status: "ACTIVE" },
    orderBy: { createdAt: "desc" },
  }) : null;
  if (!subscription) {
    return Response.json({ ok: false, error: "AI financial reports are available exclusively to active Automate subscribers." }, { status: 403 });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return Response.json({ ok: false, error: "Gemini is not configured yet. Add GEMINI_API_KEY to the server environment." }, { status: 503 });

  // Enforce a per-shop daily limit using the existing persistent rate-limit table.
  const now = new Date();
  const day = now.toISOString().slice(0, 10);
  const windowStart = new Date(`${day}T00:00:00.000Z`);
  const expiresAt = new Date(windowStart.getTime() + 2 * 86400000);
  const rateKey = createHmac("sha256", process.env.APP_ENCRYPTION_KEY || apiKey)
    .update(`gemini-insights:${shop}:${day}`).digest("hex");
  const usage = await prisma.apiRateLimit.upsert({
    where: { key: rateKey },
    create: { key: rateKey, shop, count: 1, windowStart, expiresAt },
    update: { count: { increment: 1 }, expiresAt },
  });
  if (usage.count > 10) {
    return Response.json({ ok: false, error: "Daily AI limit reached (10 reports per store). Try again tomorrow." }, { status: 429 });
  }

  try {
    const snapshot = await getProfitSnapshot(admin, shop, "30");
    const financialSummary = {
      reportingPeriodDays: snapshot.rangeDays,
      currency: snapshot.currency,
      revenue: snapshot.revenue,
      estimatedProfit: snapshot.estimatedProfit,
      estimatedMarginPercent: snapshot.storeMargin,
      productCosts: snapshot.cogs,
      recordedExpenses: snapshot.expenseTotal,
      advertisingSpend: snapshot.adSpend,
      orderCount: snapshot.orderCount,
      missingCostLines: snapshot.missingCostLines,
      alerts: snapshot.alerts.slice(0, 8).map((item: any) => ({ title: item.title, detail: item.detail })),
      topProducts: snapshot.products.slice(0, 5).map((item: any) => ({
        product: `Product ${snapshot.products.indexOf(item) + 1}`, sales: item.revenue, netProfit: item.netProfit, netMargin: item.netMargin,
      })),
    };

    const model = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: "You are ProfitPilot's financial insights assistant. Analyze only the supplied store-level financial aggregates. Do not invent, recalculate, or alter figures. Identify trends, risks, and practical next steps. Distinguish facts from hypotheses. This is business decision support, not accounting, tax, legal, or investment advice. Do not request or reveal customer personal data." }] },
          contents: [{ role: "user", parts: [{ text: `Prepare a concise financial performance report with: 1) executive summary, 2) key observations, 3) risks/data limitations, 4) three prioritized actions. Preserve the supplied currency and figures. Data: ${JSON.stringify(financialSummary)}` }] }],
          generationConfig: { temperature: 0.2, maxOutputTokens: 900 },
        }),
      },
    );
    if (!response.ok) {
      const detail = await response.text();
      console.error("Gemini API request failed", response.status, detail.slice(0, 500));
      return Response.json({ ok: false, error: "Gemini could not generate the report. Check the API key, model access, and provider quota." }, { status: 502 });
    }
    const result: any = await response.json();
    const report = result.candidates?.[0]?.content?.parts
      ?.map((part: any) => part.text || "").join("").trim();
    if (!report) return Response.json({ ok: false, error: "Gemini returned an empty report. Please try again." }, { status: 502 });
    return Response.json({ ok: true, report, remainingToday: Math.max(0, 10 - usage.count) });
  } catch (error) {
    console.error("ProfitPilot Gemini Insights failed", error);
    return Response.json({ ok: false, error: "Unable to generate insights right now. Please try again." }, { status: 500 });
  }
};

export default function ProfitManager() {
  const data = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  return <s-page heading="AI Profit Manager">
    <s-section>
      <s-banner tone="info" heading="Gemini-powered financial insights">Generate a concise report from this store's 30-day financial aggregates. ProfitPilot calculates the figures; Gemini explains the patterns and suggests actions. Google may use free-tier prompts and responses to improve its products. Do not use this free-tier integration for confidential or regulated financial data.</s-banner>
      {data.canUseAi ? <Form method="post">
        <label style={{ display: "block", marginBottom: 12 }}><input type="checkbox" name="privacyConsent" value="yes" required /> I understand that aggregated store financial metrics will be sent to Google Gemini. The free-tier data handling terms apply.</label>
        <s-button variant="primary" type="submit">Generate AI financial report</s-button>
      </Form> : <s-banner tone="info">AI financial reports are exclusive to the Automate plan. Upgrade to Automate to unlock Gemini-powered analysis.</s-banner>}
      {result?.ok && <s-section heading="Your AI financial report">
        <s-banner tone="success">Report generated. {result.remainingToday} reports remaining today.</s-banner>
        <s-paragraph>{result.report}</s-paragraph>
      </s-section>}
      {result && !result.ok && <s-banner tone="critical" heading="AI report unavailable">{result.error}</s-banner>}
    </s-section>
    <s-section heading="Rule-based recommendations">
      {data.insights.map((insight, index) => <s-section key={index}><s-text>{insight}</s-text></s-section>)}
    </s-section>
    <s-section heading="Advertising performance"><s-heading>{new Intl.NumberFormat("en-US", { style: "currency", currency: data.currency, maximumFractionDigits: 2 }).format(data.adSpend)}</s-heading><s-paragraph>Advertising costs recorded in Expenses. Campaign-level ROAS and profit attribution require a Meta Ads or Google Ads connection; these are not connected yet.</s-paragraph></s-section>
    <s-section heading="What the manager can currently assess"><s-unordered-list><s-list-item>Missing product cost data that can overstate profit.</s-list-item><s-list-item>Recorded advertising spend as a share of revenue.</s-list-item><s-list-item>Products with negative gross profit when their costs are known.</s-list-item><s-list-item>Whether recorded expenses exceed revenue in the selected period.</s-list-item></s-unordered-list></s-section>
  </s-page>;
}
export const headers: HeadersFunction = (args) => boundary.headers(args);
