import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Form, useActionData, useLoaderData } from "react-router";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { getProfitSnapshot } from "../lib/profit.server";
import prisma from "../db.server";
import { hasActiveAutomateSubscription, requireAutomateEntitlement } from "../lib/automate-entitlement.server";

const money = (value: number, currency: string) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: 2 }).format(value);

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  requireAutomateEntitlement(await hasActiveAutomateSubscription(admin));
  const data = await getProfitSnapshot(admin, session.shop);
  return { ...data, aiConfigured: Boolean(process.env.GEMINI_API_KEY), aiModel: process.env.GEMINI_MODEL || "gemini-3.5-flash-lite" };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  requireAutomateEntitlement(await hasActiveAutomateSubscription(admin));
  const form = await request.formData();
  const question = String(form.get("question") ?? "").trim().slice(0, 500);
  if (!question) return { ok: false as const, message: "Enter a question about your store." };
  const apiKey = process.env.GEMINI_API_KEY;
  const model = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
  if (!apiKey) {
    return { ok: false as const, message: "Gemini is not connected yet. Add GEMINI_API_KEY to the Vercel Preview environment for this branch, then redeploy." };
  }

  try {
    const data = await getProfitSnapshot(admin, session.shop, "30");
    const comparisonSince = new Date(Date.now() - 60 * 86400000);
    const [adRows, touchpointCount] = await Promise.all([
      prisma.metaAdInsightDaily.findMany({ where: { shop: session.shop, spendDate: { gte: comparisonSince } }, orderBy: { spendDate: "desc" }, take: 1200 }),
      prisma.attributionTouchpoint.count({ where: { shop: session.shop, occurredAt: { gte: new Date(Date.now() - 30 * 86400000) } } }),
    ]);
    const now = Date.now();
    const campaignSummary = new Map<string, any>();
    for (const row of adRows) {
      const current = row.spendDate.getTime() >= now - 30 * 86400000;
      const key = `${row.campaignName || "Unnamed campaign"} · ${row.currency}`;
      const item = campaignSummary.get(key) || { campaign: key, currentSpend: 0, currentPurchaseValue: 0, currentPurchases: 0, previousSpend: 0, previousPurchaseValue: 0, currency: row.currency };
      if (current) { item.currentSpend += row.spend; item.currentPurchaseValue += row.purchaseValue; item.currentPurchases += row.purchases; }
      else { item.previousSpend += row.spend; item.previousPurchaseValue += row.purchaseValue; }
      campaignSummary.set(key, item);
    }
    const percentChange = (current: number, previous: number) => previous > 0 ? Number(((current / previous - 1) * 100).toFixed(1)) : null;
    const marketingContext = [...campaignSummary.values()].sort((a,b) => b.currentSpend - a.currentSpend).slice(0, 15).map((item) => {
      const currentRoas = item.currentSpend > 0 ? item.currentPurchaseValue / item.currentSpend : null;
      const previousRoas = item.previousSpend > 0 ? item.previousPurchaseValue / item.previousSpend : null;
      return { ...item, currentRoas, previousRoas,
        spendChangePercent: percentChange(item.currentSpend, item.previousSpend),
        purchaseValueChangePercent: percentChange(item.currentPurchaseValue, item.previousPurchaseValue),
        roasChangePercent: currentRoas != null && previousRoas != null ? percentChange(currentRoas, previousRoas) : null };
    });
    const context = {
      reportingPeriod: "Last 30 days, compared with the preceding 30 days where advertising data exists",
      attributionCoverage: { consentedPixelTouchpointsLast30Days: touchpointCount },
      metaCampaignPerformance: marketingContext,
      currency: data.currency,
      orders: data.orderCount,
      productRevenue: data.revenue,
      grossProductSales: data.grossProductSales,
      refunds: data.refundedProductSales,
      shippingRevenue: data.shippingRevenue,
      costOfGoodsSold: data.cogs,
      recordedExpenses: data.expenseTotal,
      estimatedProfit: data.estimatedProfit,
      estimatedMarginPercent: data.storeMargin,
      advertisingSpend: data.adSpend,
      expenseBreakdown: data.expenseBreakdown,
      missingCostLines: data.missingCostLines,
      profitDataQuality: data.profitDataQuality,
      alerts: data.alerts,
      ruleBasedInsights: data.insights,
      topProducts: data.products.slice(0, 12).map((product: any) => ({
        product: product.title,
        variant: product.variantTitle,
        revenue: product.revenue,
        productCost: product.cost,
        estimatedNetContribution: product.netProfit,
        estimatedNetMarginPercent: product.netMargin,
        units: product.units,
        missingCostUnits: product.missingCostUnits,
      })),
      calculationNotes: [
        "Profit is an estimate based on Shopify order data, available product costs and recorded expenses.",
        "Shipping revenue is not the same as the carrier's shipping cost.",
        "Some expenses may be missing if the merchant has not entered them or connected the relevant provider.",
        "Product-level operating costs are allocated by revenue share; they are not actual SKU-level carrier or gateway charges.",
        "Missing product costs must never be treated as zero.",
      ],
    };

    const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      signal: AbortSignal.timeout(30000),
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{
            text: "You are ProfitPilot's careful ecommerce growth analyst. Use only supplied store, finance and advertising data. Structure every answer as: (1) What changed, with period-over-period figures; (2) Why it may have changed, separating observed evidence from hypotheses; (3) Three prioritized actions with expected mechanism and risk; (4) Missing data that could change the conclusion. Keep Meta-attributed value distinct from Shopify revenue and profit. Never invent costs, campaign results, forecasts or integrations. Do not claim causality from correlation. Label estimates and assumptions, and require merchant approval before external actions. Do not claim to execute changes, provide accounting certification or guarantee results. Keep the answer concise.",
          }],
        },
        contents: [{
          role: "user",
          parts: [{ text: `Merchant question: ${question}\n\nShop performance data (JSON):\n${JSON.stringify(context)}` }],
        }],
        generationConfig: { temperature: 0.25, maxOutputTokens: 1100 },
      }),
    });
    if (!response.ok) {
      const errorBody = await response.text();
      console.error("Gemini request failed:", response.status, errorBody.slice(0, 500));
      let detail = "Gemini could not complete the analysis.";
      try {
        const parsed = JSON.parse(errorBody);
        const providerMessage = String(parsed?.error?.message || "").slice(0, 240);
        if (providerMessage) detail = providerMessage;
      } catch { /* Keep the safe generic message when the provider response is not JSON. */ }
      const hint = response.status === 401 || response.status === 403
        ? "Check that GEMINI_API_KEY is valid and has Gemini API access."
        : response.status === 404
          ? `The configured Gemini model (${model}) is unavailable for this API key. Check GEMINI_MODEL.`
          : response.status === 429
            ? "The Gemini quota or rate limit was reached. Check Google AI usage limits."
            : "Check the Gemini API response and try again.";
      return { ok: false as const, message: `${detail} ${hint}` };
    }
    const result = await response.json() as any;
    const answer = (result.candidates?.[0]?.content?.parts ?? [])
      .map((part: any) => typeof part.text === "string" ? part.text : "")
      .filter(Boolean)
      .join("\n")
      .trim();
    if (!answer) return { ok: false as const, message: "Gemini returned an empty answer. Please try again." };
    return { ok: true as const, answer, model };
  } catch (error) {
    console.error("ProfitPilot AI analysis failed:", error);
    return { ok: false as const, message: "The analysis could not be completed. Please try again." };
  }
};

export default function ProfitManager() {
  const data = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  return <s-page heading="AI Business Analysis">
    <s-section>
      {data.aiConfigured
        ? <s-banner tone="success" heading="Gemini API key configured">Selected model: {data.aiModel}. Ask about profit, products, advertising efficiency, attribution and business performance. A successful live request is still required to verify provider access.</s-banner>
        : <s-banner tone="warning" heading="Gemini API key required">The AI analyst is ready, but no GEMINI_API_KEY is configured for this deployment. Add the key as a server-only Vercel Preview environment variable for this branch, then redeploy. The model can be changed with GEMINI_MODEL (default: gemini-3.5-flash-lite).</s-banner>}
      <Form method="post">
        <s-stack direction="block" gap="base">
          <label htmlFor="profitpilot-question">Ask your business analyst</label>
          <textarea id="profitpilot-question" name="question" rows={3} maxLength={500} required placeholder="Why did my profit decrease, and what should I check first?" style={{ width: "100%", padding: "12px", border: "1px solid #9ca3af", borderRadius: "8px", font: "inherit" }} />
          <s-button type="submit" variant="primary" disabled={!data.aiConfigured}>Analyze my store</s-button>
        </s-stack>
      </Form>
      {result && <s-section heading={result.ok ? "Your AI analysis" : "Analysis status"}>
        {result.ok
          ? <><s-badge tone="success">{result.model}</s-badge><s-paragraph>{result.answer}</s-paragraph></>
          : <s-banner tone="warning">{result.message}</s-banner>}
      </s-section>}
    </s-section>
    <s-section heading="30-day financial snapshot">
      <s-grid gridTemplateColumns="repeat(2,minmax(0,1fr))" gap="base">
        <s-grid-item><s-section heading="Revenue"><s-heading>{money(data.revenue, data.currency)}</s-heading></s-section></s-grid-item>
        <s-grid-item><s-section heading="Estimated profit"><s-heading>{money(data.estimatedProfit, data.currency)}</s-heading></s-section></s-grid-item>
        <s-grid-item><s-section heading="Estimated margin"><s-heading>{data.storeMargin.toFixed(1)}%</s-heading></s-section></s-grid-item>
        <s-grid-item><s-section heading="Ad spend"><s-heading>{money(data.adSpend, data.currency)}</s-heading></s-section></s-grid-item>
      </s-grid>
      <s-paragraph>{data.orderCount} orders · {data.missingCostLines} order lines with missing product costs · {data.expenseCount} recorded expense entries.</s-paragraph>
    </s-section>
    <s-section heading="Rule-based recommendations">
      {data.insights.map((insight: string, index: number) => <s-section key={index}><s-text>{insight}</s-text></s-section>)}
    </s-section>
    <s-section heading="Data quality and calculation notes">
      <s-paragraph>ProfitPilot's current profit is an estimate, not a reconciled accounting statement. Shipping, payment fees, taxes and other costs may be incomplete unless synced or entered. Product-level operating costs are allocated by revenue share.</s-paragraph>
      <s-link href="/app/ads">Manage advertising connections</s-link>
      <s-link href="/app/expenses">Review expenses</s-link>
      <s-link href="/app/products">Review product costs</s-link>
    </s-section>
  </s-page>;
}
export const headers: HeadersFunction = (args) => boundary.headers(args);
