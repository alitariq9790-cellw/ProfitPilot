import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import prisma from "../db.server";
import { calculateReorderPlan } from "../lib/inventory-intelligence.server";
import { hasActiveAutomateSubscription } from "../lib/automate-entitlement.server";

const VARIANTS_QUERY = `#graphql
  query InventoryVariants($after: String) {
    productVariants(first: 100, after: $after) {
      edges {
        cursor
        node {
          id
          title
          sku
          inventoryQuantity
          inventoryItem {
            tracked
            unitCost { amount currencyCode }
          }
          product { title status }
        }
      }
      pageInfo { hasNextPage endCursor }
    }
    shop { currencyCode }
  }`;

const ORDERS_QUERY = `#graphql
  query InventoryDemandOrders($after: String, $query: String!) {
    orders(first: 100, after: $after, sortKey: CREATED_AT, reverse: true, query: $query) {
      edges {
        cursor
        node {
          cancelledAt
          createdAt
          lineItems(first: 250) {
            edges {
              node {
                quantity
                currentQuantity
                variant { id }
              }
            }
          }
        }
      }
      pageInfo { hasNextPage endCursor }
    }
  }`;

async function readGraphQL(admin: any, query: string, variables: Record<string, unknown>) {
  const response = await admin.graphql(query, { variables });
  const body = await response.json();
  if (body.errors?.length) throw new Error(body.errors.map((error: any) => error.message).join("; "));
  if (!body.data) throw new Error("Shopify returned an empty inventory response.");
  return body.data;
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const [openPurchaseOrders, historicalPurchaseOrders] = await Promise.all([
    prisma.purchaseOrder.findMany({ where: { shop: session.shop, status: { in: ["ordered", "partially_received"] } }, select: { lines: { select: { variantId: true, quantity: true, receivedQuantity: true } } } }),
    prisma.purchaseOrder.findMany({ where: { shop: session.shop, status: { in: ["ordered", "partially_received", "received"] } }, select: { orderedAt: true, supplier: { select: { name: true, leadTimeDays: true, minimumOrderQuantity: true, orderMultiple: true } }, lines: { select: { variantId: true, receipts: { select: { receivedAt: true } } } } } }),
  ]);
  const incomingByVariant = new Map<string, number>();
  for (const po of openPurchaseOrders) for (const line of po.lines) {
    if (!line.variantId) continue;
    incomingByVariant.set(line.variantId, (incomingByVariant.get(line.variantId) ?? 0) + Math.max(0, line.quantity - line.receivedQuantity));
  }
  // Estimate replenishment lead time from actual first-receipt dates on prior purchase orders.
  const leadTimeSamples = new Map<string, number[]>();
  for (const po of historicalPurchaseOrders) for (const line of po.lines) {
    if (!line.variantId || line.receipts.length === 0) continue;
    const firstReceipt = line.receipts.reduce((earliest, receipt) => receipt.receivedAt < earliest ? receipt.receivedAt : earliest, line.receipts[0].receivedAt);
    const days = (firstReceipt.getTime() - po.orderedAt.getTime()) / 86400000;
    if (!Number.isFinite(days) || days < 0 || days > 365) continue;
    const samples = leadTimeSamples.get(line.variantId) ?? [];
    samples.push(days);
    leadTimeSamples.set(line.variantId, samples);
  }
  const leadTimeByVariant = new Map<string, number>();
  const supplierPolicyByVariant = new Map<string, { name: string; leadTimeDays: number; minimumOrderQuantity: number; orderMultiple: number; orderedAt: Date }>();
  for (const po of historicalPurchaseOrders) for (const line of po.lines) {
    if (!line.variantId) continue;
    const current = supplierPolicyByVariant.get(line.variantId);
    if (!current || po.orderedAt > current.orderedAt) supplierPolicyByVariant.set(line.variantId, {
      name: po.supplier.name,
      leadTimeDays: Math.max(1, Math.min(180, po.supplier.leadTimeDays || 30)),
      minimumOrderQuantity: Math.max(1, po.supplier.minimumOrderQuantity || 1),
      orderMultiple: Math.max(1, po.supplier.orderMultiple || 1),
      orderedAt: po.orderedAt,
    });
  }
  for (const [variantId, samples] of leadTimeSamples) {
    samples.sort((a, b) => a - b);
    const middle = Math.floor(samples.length / 2);
    const median = samples.length % 2 ? samples[middle] : (samples[middle - 1] + samples[middle]) / 2;
    leadTimeByVariant.set(variantId, Math.max(1, Math.min(90, Math.round(median))));
  }
  const since = new Date();
  since.setDate(since.getDate() - 365);
  const dateQuery = `created_at:>=${since.toISOString()}`;

  const variants: any[] = [];
  let variantAfter: string | null = null;
  let variantHasNext = true;
  let currency = "USD";
  while (variantHasNext && variants.length < 2000) {
    const data = await readGraphQL(admin, VARIANTS_QUERY, { after: variantAfter });
    currency = data.shop?.currencyCode || currency;
    const connection = data.productVariants;
    variants.push(...(connection?.edges ?? []).map((edge: any) => edge.node));
    variantHasNext = Boolean(connection?.pageInfo?.hasNextPage);
    variantAfter = connection?.pageInfo?.endCursor ?? null;
    if (!variantAfter && variantHasNext) throw new Error("Shopify inventory pagination stopped unexpectedly.");
  }

  const dailyByVariant = new Map<string, Map<string, number>>();
  const storeDaily = new Map<string, number>();
  const dateKey = (value: Date) => value.toISOString().slice(0, 10);
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const startDay = new Date(today);
  startDay.setUTCDate(startDay.getUTCDate() - 364);
  const dayKeys = Array.from({ length: 365 }, (_, i) => {
    const d = new Date(startDay); d.setUTCDate(d.getUTCDate() + i); return dateKey(d);
  });
  let orderAfter: string | null = null;
  let orderHasNext = true;
  let scannedOrders = 0;
  while (orderHasNext && scannedOrders < 5000) {
    const data = await readGraphQL(admin, ORDERS_QUERY, { after: orderAfter, query: dateQuery });
    const connection = data.orders;
    for (const edge of connection?.edges ?? []) {
      scannedOrders++;
      const order = edge.node;
      if (order.cancelledAt) continue;
      for (const lineEdge of order.lineItems?.edges ?? []) {
        const line = lineEdge.node;
        const variantId = line.variant?.id;
        if (!variantId) continue;
        const units = Math.max(0, Number(line.currentQuantity ?? line.quantity ?? 0));
        const key = dateKey(new Date(order.createdAt));
        if (key < dayKeys[0] || key > dayKeys[364]) continue;
        const series = dailyByVariant.get(variantId) ?? new Map<string, number>();
        series.set(key, (series.get(key) ?? 0) + units);
        dailyByVariant.set(variantId, series);
        storeDaily.set(key, (storeDaily.get(key) ?? 0) + units);
      }
    }
    orderHasNext = Boolean(connection?.pageInfo?.hasNextPage) && scannedOrders < 5000;
    orderAfter = connection?.pageInfo?.endCursor ?? null;
    if (!orderAfter && orderHasNext) throw new Error("Shopify order pagination stopped unexpectedly.");
  }

  // Store-level seasonal indices are shrunk toward 1.0 to avoid overreacting to thin data.
  const storeMean = dayKeys.reduce((sum, key) => sum + (storeDaily.get(key) ?? 0), 0) / 365;
  const weekdayTotals = Array.from({ length: 7 }, () => ({ total: 0, days: 0 }));
  const monthTotals = Array.from({ length: 12 }, () => ({ total: 0, days: 0 }));
  for (const key of dayKeys) {
    const d = new Date(key + "T00:00:00.000Z"); const value = storeDaily.get(key) ?? 0;
    weekdayTotals[d.getUTCDay()].total += value; weekdayTotals[d.getUTCDay()].days++;
    monthTotals[d.getUTCMonth()].total += value; monthTotals[d.getUTCMonth()].days++;
  }
  const weekdayIndex = weekdayTotals.map((x) => storeMean > 0 ? Math.max(0.7, Math.min(1.3, ((x.total / Math.max(1,x.days)) / storeMean) * 0.45 + 0.55)) : 1);
  const monthIndex = monthTotals.map((x) => {
    const monthMean = x.total / Math.max(1, x.days);
    return storeMean > 0 ? Math.max(0.65, Math.min(1.45, (monthMean / storeMean) * 0.35 + 0.65)) : 1;
  });
  const rows = variants
    .filter((variant) => variant.inventoryItem?.tracked)
    .map((variant) => {
      const available = Number(variant.inventoryQuantity ?? 0);
      const series = dailyByVariant.get(variant.id) ?? new Map<string, number>();
      const values = dayKeys.map((key) => series.get(key) ?? 0);
      const unitsSold = values.reduce((sum, n) => sum + n, 0);
      const unitsSold7d = values.slice(-7).reduce((sum, n) => sum + n, 0);
      const unitsSold30d = values.slice(-30).reduce((sum, n) => sum + n, 0);
      const unitsSold90d = values.slice(-90).reduce((sum, n) => sum + n, 0);
      const baseline = unitsSold90d / 90;
      const recent = unitsSold30d / 30;
      // Damped log-linear trend on the latest 90 daily observations.
      const logs = values.slice(-90).map((v) => Math.log1p(v));
      const meanX = 44.5; const meanY = logs.reduce((a,b)=>a+b,0) / Math.max(1,logs.length);
      let numerator = 0, denominator = 0;
      logs.forEach((v,i)=>{ numerator += (i-meanX)*(v-meanY); denominator += (i-meanX)**2; });
      const rawSlope = denominator ? numerator / denominator : 0;
      const dailyTrend = Math.max(-0.004, Math.min(0.004, rawSlope * 0.22));
      const variantWeekday = Array.from({ length: 7 }, (_, day) => {
        const sample = values.slice(-84).filter((_,i) => new Date(dayKeys[dayKeys.length-84+i] + "T00:00:00.000Z").getUTCDay() === day);
        const avg = sample.length ? sample.reduce((a,b)=>a+b,0)/sample.length : baseline;
        const raw = baseline > 0 ? avg / baseline : 1;
        const shrink = sample.length / (sample.length + 28);
        return Math.max(0.65, Math.min(1.45, 1 + (raw - 1) * shrink));
      });
      const forecastFor = (horizon: number) => {
        let total = 0;
        for (let i=1;i<=horizon;i++) {
          const future = new Date(today); future.setUTCDate(future.getUTCDate()+i);
          const dow = future.getUTCDay(); const month = future.getUTCMonth();
          const trendFactor = Math.exp(dailyTrend * Math.min(i,45) * 0.5);
          const season = weekdayIndex[dow] * variantWeekday[dow] * monthIndex[month];
          total += Math.max(0, (baseline * 0.65 + recent * 0.35) * trendFactor * season);
        }
        return total;
      };
      const forecast7d = forecastFor(7);
      const forecast30d = forecastFor(30);
      const forecastDailyDemand = forecast30d / 30;
      const residuals = values.slice(-90).map((v) => v - baseline);
      const residualStd = Math.sqrt(residuals.reduce((a,b)=>a+b*b,0) / Math.max(1,residuals.length));
      const forecastUncertainty = residualStd * Math.sqrt(30) * 1.28;
      const forecastLower = Math.max(0, forecast30d - forecastUncertainty);
      const forecastUpper = forecast30d + forecastUncertainty;
      const incoming = incomingByVariant.get(variant.id) ?? 0;
      const inventoryPosition = available + incoming;
      const daysRemaining = forecastDailyDemand > 0 ? inventoryPosition / forecastDailyDemand : null;
      const supplierPolicy = supplierPolicyByVariant.get(variant.id);
      const leadTimeDays = leadTimeByVariant.get(variant.id) ?? supplierPolicy?.leadTimeDays ?? 30;
      // Service-level reorder point: forecast demand through supplier lead time plus
      // 95% one-sided safety stock. Daily volatility is measured from the last 90 days.
      const demandMean = values.slice(-90).reduce((sum, value) => sum + value, 0) / 90;
      const demandVariance = values.slice(-90).reduce((sum, value) => sum + (value - demandMean) ** 2, 0) / 89;
      const dailyDemandStd = Math.sqrt(Math.max(0, demandVariance));
      // Apply the validated 95% service-level policy to the forecast and observed volatility.
      const reorderPlan = calculateReorderPlan({
        forecastDailyDemand,
        dailyDemandStd,
        leadTimeDays,
        available,
        incoming,
        reviewPeriodDays: 14,
        serviceLevelZ: 1.645,
      });
      const safetyStock = reorderPlan.safetyStock;
      const reorderPoint = reorderPlan.reorderPoint;
      const orderUpToLevel = reorderPlan.orderUpToLevel;
      const reorderTargetDays = leadTimeDays + reorderPlan.reviewPeriodDays;
      const demandTrend = baseline > 0 ? (recent / baseline - 1) * 100 : null;
      const rawSuggestedReorder = reorderPlan.suggestedReorder;
      const orderMultiple = supplierPolicy?.orderMultiple ?? 1;
      const minimumOrderQuantity = supplierPolicy?.minimumOrderQuantity ?? 1;
      const suggestedReorder = rawSuggestedReorder > 0
        ? Math.max(minimumOrderQuantity, Math.ceil(rawSuggestedReorder / orderMultiple) * orderMultiple)
        : 0;
      const unitCost = variant.inventoryItem?.unitCost?.amount;
      const cost = unitCost == null ? null : Number(unitCost);
      let status = "Healthy";
      if (available <= 0) status = "Out of stock";
      else if (available <= 5 || (daysRemaining != null && daysRemaining <= 7)) status = "Reorder soon";
      else if (daysRemaining != null && daysRemaining <= 14) status = "Watch";
      return {
        id: variant.id,
        product: variant.product?.title ?? "Untitled product",
        variant: variant.title === "Default Title" ? "" : variant.title,
        sku: variant.sku ?? "",
        available,
        incoming,
        inventoryPosition,
        unitsSold,
        unitsSold7d,
        unitsSold30d,
        forecast7d,
        forecast30d,
        forecastLower,
        forecastUpper,
        forecastDailyDemand,
        leadTimeDays,
        hasLeadTimeHistory: leadTimeByVariant.has(variant.id),
        supplierName: supplierPolicy?.name ?? null,
        supplierMinimumOrderQuantity: supplierPolicy?.minimumOrderQuantity ?? null,
        supplierOrderMultiple: supplierPolicy?.orderMultiple ?? null,
        reorderTargetDays,
        safetyStock,
        reorderPoint,
        orderUpToLevel,
        dailyDemandStd,
        dailyVelocity30d: baseline,
        dailyVelocity7d: unitsSold7d / 7,
        demandTrend,
        daysRemaining,
        suggestedReorder,
        unitCost: cost != null && Number.isFinite(cost) ? cost : null,
        status,
      };
    })
    .sort((a, b) => {
      const rank = (status: string) => status === "Out of stock" ? 0 : status === "Reorder soon" ? 1 : status === "Watch" ? 2 : 3;
      return rank(a.status) - rank(b.status) || (a.daysRemaining ?? 9999) - (b.daysRemaining ?? 9999);
    });

  let aiForecasting = false;
  let aiRefinedVariants = 0;
  const automateActive = await hasActiveAutomateSubscription(admin);
  let aiForecastNote = automateActive
    ? "Seasonality-aware statistical model active; configure GEMINI_API_KEY for AI refinement."
    : "Statistical forecasting is available. Gemini-powered forecast refinement is exclusive to an active Automate subscription.";
  const geminiKey = process.env.GEMINI_API_KEY;
  if (automateActive && geminiKey && rows.some((row) => row.unitsSold > 0)) {
    try {
      const candidates = rows.filter((row) => row.unitsSold > 0).slice(0, 12);
      const payload = candidates.map((row) => ({
        id: row.id,
        product: row.product,
        sku: row.sku,
        dailyUnits: dayKeys.map((key) => dailyByVariant.get(row.id)?.get(key) ?? 0),
        baselineForecast7d: Number(row.forecast7d.toFixed(2)),
        baselineForecast30d: Number(row.forecast30d.toFixed(2)),
      }));
      const response = await fetch("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent", {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": geminiKey },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: "You are a conservative retail demand forecasting model. Use the supplied 365 daily sales observations to infer trend, weekday seasonality, month/annual seasonality and intermittent demand. Do not invent promotions, holidays, stockouts or external events. Return forecasts only for supplied variant IDs. Keep forecasts close to the statistical baseline unless the time series supports a meaningful change. Output valid JSON only." }] },
          contents: [{ role: "user", parts: [{ text: JSON.stringify({ today: dateKey(today), horizonDays: [7, 30], variants: payload, output: { forecasts: [{ id: "exact input id", forecast7d: "non-negative number", forecast30d: "non-negative number" }] } }) }] }],
          generationConfig: { temperature: 0.1, responseMimeType: "application/json" },
        }),
      });
      const body: any = await response.json();
      if (!response.ok) throw new Error(body?.error?.message || "Gemini forecasting request failed.");
      const raw = body.candidates?.[0]?.content?.parts?.map((part: any) => part.text || "").join("") || "";
      const parsed = JSON.parse(raw);
      const predictions = new Map<string, any>((parsed.forecasts || []).map((item: any) => [String(item.id), item]));
      for (const row of candidates) {
        const prediction = predictions.get(row.id);
        const next7 = Number(prediction?.forecast7d);
        const next30 = Number(prediction?.forecast30d);
        if (!Number.isFinite(next7) || !Number.isFinite(next30) || next7 < 0 || next30 < 0) continue;
        // Clamp AI outputs to 50–200% of the independently calculated baseline to reduce hallucinated spikes.
        const forecast7d = Math.max(row.forecast7d * 0.5, Math.min(row.forecast7d * 2, next7));
        const forecast30d = Math.max(row.forecast30d * 0.5, Math.min(row.forecast30d * 2, next30));
        const baseline30d = row.forecast30d;
        const lowerWidth = Math.max(0, baseline30d - row.forecastLower);
        const upperWidth = Math.max(0, row.forecastUpper - baseline30d);
        const ratio = baseline30d > 0 ? forecast30d / baseline30d : 1;
        row.forecast7d = forecast7d;
        row.forecast30d = forecast30d;
        row.forecastDailyDemand = forecast30d / 30;
        row.daysRemaining = row.forecastDailyDemand > 0 ? row.inventoryPosition / row.forecastDailyDemand : null;
        const rawReorder = row.forecastDailyDemand > 0 ? Math.max(0, Math.ceil(row.forecastDailyDemand * row.reorderTargetDays - row.inventoryPosition)) : 0;
        const multiple = row.supplierOrderMultiple ?? 1;
        row.suggestedReorder = rawReorder > 0 ? Math.max(row.supplierMinimumOrderQuantity ?? 1, Math.ceil(rawReorder / multiple) * multiple) : 0;
        row.forecastLower = Math.max(0, forecast30d - lowerWidth * ratio);
        row.forecastUpper = forecast30d + upperWidth * ratio;
        aiRefinedVariants++;
      }
      aiForecasting = aiRefinedVariants > 0;
      if (aiForecasting) aiForecastNote = `Gemini AI refined forecasts for ${aiRefinedVariants} top-selling variants using daily history and seasonality. Outputs are constrained to 50–200% of the independently calculated baseline.`;
    } catch {
      aiForecastNote = "AI refinement was unavailable for this refresh; the seasonality-aware statistical forecast remains active.";
    }
  }
  return {
    rows,
    currency,
    aiForecasting,
    aiRefinedVariants,
    aiForecastNote,
    scannedOrders,
    scannedVariants: variants.length,
    inventoryCapped: variants.length >= 2000 && variantHasNext,
    ordersCapped: scannedOrders >= 5000 && orderHasNext,
  };
};

function money(value: number, currency: string) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: 2 }).format(value);
}

export default function InventoryIntelligence() {
  const data = useLoaderData<typeof loader>();
  const urgent = data.rows.filter((row) => row.status === "Out of stock" || row.status === "Reorder soon");
  const watch = data.rows.filter((row) => row.status === "Watch");
  const noDemand = data.rows.filter((row) => row.unitsSold === 0);
  const stockValue = data.rows.reduce((sum, row) => sum + (row.unitCost == null ? 0 : row.unitCost * row.available), 0);
  return (
    <s-page heading="Inventory intelligence">
      <s-section>
        <s-banner tone="info" heading="Stock health from your Shopify data">
          Inventory quantities and product costs come from Shopify. Forecasts use up to 365 days of Shopify order history, a damped demand trend, product-level weekday seasonality and store-level monthly/weekly seasonal indices. The 7-day and 30-day forecasts include an approximate planning range based on recent demand volatility. {data.aiForecastNote} Reorder targets use available stock plus outstanding purchase orders and a variant-specific median receipt lead time where history exists, with a 30-day default and a 7-day safety buffer. Historical stockout correction and promotion/marketing inputs are not yet included; forecasts are planning estimates, not guarantees.
        </s-banner>
        {data.inventoryCapped && <s-banner tone="warning">The inventory scan reached its 2,000-variant safety limit. This view may not include every product.</s-banner>}
        {data.ordersCapped && <s-banner tone="warning">The demand scan reached its 5,000-order safety limit. Sales velocity may be understated.</s-banner>}
      </s-section>
      <s-grid gridTemplateColumns="repeat(2, minmax(0, 1fr))" gap="base">
        <s-grid-item><s-section heading="Tracked variants"><s-heading>{data.rows.length.toLocaleString()}</s-heading></s-section></s-grid-item>
        <s-grid-item><s-section heading="Out of stock / reorder soon"><s-heading>{urgent.length.toLocaleString()}</s-heading></s-section></s-grid-item>
        <s-grid-item><s-section heading="Watch list"><s-heading>{watch.length.toLocaleString()}</s-heading></s-section></s-grid-item>
        <s-grid-item><s-section heading="Estimated stock cost value"><s-heading>{money(stockValue, data.currency)}</s-heading><s-text>Only variants with a Shopify unit cost</s-text></s-section></s-grid-item>
      </s-grid>
      <s-section heading="Reorder and stock health">
        {data.rows.length === 0 ? <s-paragraph>No tracked inventory variants were returned by Shopify.</s-paragraph> : (
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="primary">Product / variant</s-table-header>
              <s-table-header>SKU</s-table-header>
              <s-table-header>Available</s-table-header>
              <s-table-header>Incoming</s-table-header>
              <s-table-header>Inventory position</s-table-header>
              <s-table-header>Sold · 7 days</s-table-header>
              <s-table-header>Sold · 30 days</s-table-header>
              <s-table-header>Forecast · 30 days</s-table-header>
              <s-table-header>Planning range</s-table-header>
              <s-table-header>Demand trend</s-table-header>
              <s-table-header>Estimated days left</s-table-header>
              <s-table-header>Preferred supplier</s-table-header>
              <s-table-header>Lead time</s-table-header>
              <s-table-header>Safety stock</s-table-header>
              <s-table-header>Reorder point</s-table-header>
              <s-table-header>Suggested reorder</s-table-header>
              <s-table-header>Unit cost</s-table-header>
              <s-table-header>Status</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {data.rows.map((row) => (
                <s-table-row key={row.id}>
                  <s-table-cell>{row.product}{row.variant ? ` · ${row.variant}` : ""}</s-table-cell>
                  <s-table-cell>{row.sku || "—"}</s-table-cell>
                  <s-table-cell>{row.available.toLocaleString()}</s-table-cell>
                  <s-table-cell>{row.incoming.toLocaleString()}</s-table-cell>
                  <s-table-cell>{row.inventoryPosition.toLocaleString()}</s-table-cell>
                  <s-table-cell>{row.unitsSold7d.toLocaleString()}</s-table-cell>
                  <s-table-cell>{row.unitsSold30d.toLocaleString()}</s-table-cell>
                  <s-table-cell>{row.forecast30d.toFixed(1)}</s-table-cell>
                  <s-table-cell>{row.forecastLower.toFixed(1)}–{row.forecastUpper.toFixed(1)}</s-table-cell>
                  <s-table-cell>{row.demandTrend == null ? "—" : `${row.demandTrend >= 0 ? "+" : ""}${row.demandTrend.toFixed(0)}%`}</s-table-cell>
                  <s-table-cell>{row.daysRemaining == null ? "No recent sales" : `${row.daysRemaining.toFixed(1)} days`}</s-table-cell>
                  <s-table-cell>{row.supplierName ?? "Not assigned"}</s-table-cell>
                  <s-table-cell>{row.hasLeadTimeHistory ? `${row.leadTimeDays} days actual` : `${row.leadTimeDays} days estimated`}</s-table-cell>
                  <s-table-cell>{row.safetyStock.toLocaleString()}</s-table-cell>
                  <s-table-cell>{row.reorderPoint.toLocaleString()}</s-table-cell>
                  <s-table-cell>{row.suggestedReorder == null ? "Insufficient demand data" : row.suggestedReorder.toLocaleString()}</s-table-cell>
                  <s-table-cell>{row.unitCost == null ? "Missing" : money(row.unitCost, data.currency)}</s-table-cell>
                  <s-table-cell>{row.status}</s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        )}
      </s-section>
      <s-section slot="aside" heading="Inventory signals">
        <s-paragraph><strong>{urgent.length}</strong> variants are out of stock or have five or fewer units / an estimated seven days or less of stock.</s-paragraph>
        <s-paragraph><strong>{watch.length}</strong> variants have an estimated 8–14 days of stock based on recent sales.</s-paragraph>
        <s-paragraph><strong>{noDemand.length}</strong> variants had no recorded sales in the 30-day demand window. Review these for slow-moving inventory; zero recent sales does not prove an item is obsolete.</s-paragraph>
        <s-paragraph>Forecast combines a damped 90-day trend, a product-specific weekday profile, and store-level monthly seasonality over 365 days. The planning range is an approximate interval based on recent residual volatility, not a statistical guarantee. Where receipt history exists, lead time is estimated from the median days between purchase-order creation and the first recorded receipt for that variant (bounded to 1–90 days). Reorder targets use a 95% one-sided service-level safety-stock estimate, forecast demand during supplier lead time, and a 14-day review cycle. Incoming purchase-order quantities reduce the suggested buy. Variants without receipt history use a 30-day default lead time.</s-paragraph>
        {data.inventoryCapped && <s-banner tone="warning">The inventory scan reached its 2,000-variant safety limit. This view may not include every product.</s-banner>}
        {data.ordersCapped && <s-banner tone="warning">The demand scan reached its 5,000-order safety limit. Sales velocity may be understated.</s-banner>}
        <s-paragraph>Scanned {data.scannedVariants.toLocaleString()} variants and {data.scannedOrders.toLocaleString()} orders. No inventory or purchase-order changes are made by this page.</s-paragraph>
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (args) => boundary.headers(args);
