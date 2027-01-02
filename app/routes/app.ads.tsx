import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Form, useActionData, useLoaderData } from "react-router";
import { authenticate } from "../shopify.server.js";
import prisma from "../db.server.js";
import { syncProvider } from "../lib/ad-platforms.server";
import { analyzeCreativePerformance } from "../lib/creative-intelligence.server";
import { hasActiveAutomateSubscription, requireAutomateEntitlement } from "../lib/automate-entitlement.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const url = new URL(request.url);
  const rawRange = url.searchParams.get("range") || "30";
  const days = ["7", "30", "90"].includes(rawRange) ? Number(rawRange) : 30;
  const since = new Date(Date.now() - days * 86400000);
  const attributionWindow = ["1d_click", "7d_click", "1d_view", "7d_view"].includes(url.searchParams.get("window") || "") ? url.searchParams.get("window")! : "7d_click";
  const [connections, spend, metaAds, metaAttribution] = await Promise.all([
    prisma.adPlatformConnection.findMany({ where: { shop: session.shop }, orderBy: [{ provider: "asc" }, { accountName: "asc" }] }),
    prisma.adSpendDaily.findMany({ where: { shop: session.shop, provider: "meta", spendDate: { gte: since } }, orderBy: { spendDate: "desc" } }),
    prisma.metaAdInsightDaily.findMany({ where: { shop: session.shop, spendDate: { gte: since } }, orderBy: { spendDate: "desc" } }),
    prisma.metaAdAttributionDaily.findMany({ where: { shop: session.shop, spendDate: { gte: since }, attributionWindow }, orderBy: { spendDate: "desc" } })
  ]);
  let shopifyTotalOrders = 0, shopifyTotalRevenue = 0, shopifyMetaOrders = 0, shopifyMetaRevenue = 0, shopCurrency = "USD";
  const firstTimeCustomerIds = new Set<string>();
  const shopifyCampaignOrders: Array<{ id: string; campaign: string; revenue: number; currency: string }> = [];
  let orderAfter: string | null = null, hasMoreOrders = true;
  while (hasMoreOrders && shopifyTotalOrders < 10000) {
    const response: Response = await admin.graphql(`#graphql
      query MetaShopifyReconciliation($after: String, $query: String!) {
        orders(first: 100, after: $after, sortKey: CREATED_AT, reverse: true, query: $query) {
          edges { cursor node { id createdAt sourceName landingPageUrl referringSite customer { id numberOfOrders } currentTotalPriceSet { shopMoney { amount currencyCode } } currentSubtotalPriceSet { shopMoney { amount currencyCode } } } }
          pageInfo { hasNextPage endCursor }
        }
        shop { currencyCode }
      }`, { variables: { after: orderAfter, query: `created_at:>=${since.toISOString()}` } });
    const body: any = await response.json();
    if (body.errors?.length) throw new Error(body.errors.map((e: any) => e.message).join("; "));
    shopCurrency = body.data?.shop?.currencyCode || shopCurrency;
    const connection: any = body.data?.orders;
    for (const edge of connection?.edges || []) {
      const order = edge.node;
      const amount = Number(order.currentTotalPriceSet?.shopMoney?.amount || 0);
      const currency = order.currentTotalPriceSet?.shopMoney?.currencyCode || shopCurrency;
      if (currency === shopCurrency && Number.isFinite(amount)) shopifyTotalRevenue += amount;
      shopifyTotalOrders++;
      if (order.customer?.id && Number(order.customer.numberOfOrders) === 1) firstTimeCustomerIds.add(String(order.customer.id));
      let source = String(order.sourceName || "").toLowerCase();
      let referrer = String(order.referringSite || "").toLowerCase();
      try { referrer = referrer ? new URL(referrer).hostname.toLowerCase() : ""; } catch {}
      let utm = "", utmMedium = "", utmCampaign = "", hasFbClickId = false;
      try { const params = new URL(order.landingPageUrl || "https://invalid.local").searchParams; utm = (params.get("utm_source") || "").toLowerCase(); utmMedium = (params.get("utm_medium") || "").toLowerCase(); utmCampaign = (params.get("utm_campaign") || "").trim(); hasFbClickId = params.has("fbclid"); } catch {}
      const isMeta = hasFbClickId || ["facebook", "instagram", "meta", "fb", "ig"].some((v) => source.includes(v) || utm.includes(v) || referrer.includes(v)) || (["paid_social", "paidsocial", "cpc"].some((v) => utmMedium.includes(v)) && (referrer.includes("facebook") || referrer.includes("instagram")));
      const productRevenue = Number(order.currentSubtotalPriceSet?.shopMoney?.amount ?? amount);
      if (isMeta && utmCampaign && currency === shopCurrency && Number.isFinite(productRevenue)) shopifyCampaignOrders.push({ id: String(order.id), campaign: utmCampaign, revenue: productRevenue, currency });
      if (isMeta) { shopifyMetaOrders++; if (currency === shopCurrency && Number.isFinite(amount)) shopifyMetaRevenue += amount; }
    }
    hasMoreOrders = Boolean(connection?.pageInfo?.hasNextPage);
    orderAfter = connection?.pageInfo?.endCursor || null;
    if (!orderAfter && hasMoreOrders) throw new Error("Shopify order pagination stopped unexpectedly.");
  }
  const shopifyNewCustomers = firstTimeCustomerIds.size;
  const campaignCostByOrder = new Map<string, number>();
  const campaignCostsByCurrency = new Map<string, { cogs: number; directCosts: number; ordersWithCost: number }>();
  const campaignOrderIds = shopifyCampaignOrders.map((order) => order.id);
  for (let offset = 0; offset < campaignOrderIds.length; offset += 300) {
    const batch = campaignOrderIds.slice(offset, offset + 300);
    const [costRows, directExpenses] = await Promise.all([
      prisma.orderLineCostSnapshot.findMany({ where: { shop: session.shop, orderId: { in: batch } }, select: { orderId: true, quantityAtCapture: true, unitCost: true, currencyCode: true } }),
      prisma.expense.findMany({ where: { shop: session.shop, orderId: { in: batch }, OR: [{ currencyCode: null }, { currencyCode: shopCurrency }] }, select: { orderId: true, amount: true } })
    ]);
    for (const row of costRows) {
      if (row.unitCost == null || (row.currencyCode && row.currencyCode !== shopCurrency)) continue;
      campaignCostByOrder.set(row.orderId, (campaignCostByOrder.get(row.orderId) || 0) + row.unitCost * row.quantityAtCapture);
    }
    for (const row of directExpenses) {
      if (!row.orderId) continue;
      campaignCostByOrder.set(row.orderId, (campaignCostByOrder.get(row.orderId) || 0) + row.amount);
    }
  }
  const campaignShopifyMap = new Map<string, { campaign: string; revenue: number; orders: number; knownCosts: number; ordersWithCost: number }>();
  for (const order of shopifyCampaignOrders) {
    const key = order.campaign.toLowerCase();
    const row = campaignShopifyMap.get(key) || { campaign: order.campaign, revenue: 0, orders: 0, knownCosts: 0, ordersWithCost: 0 };
    row.revenue += order.revenue; row.orders += 1;
    const cost = campaignCostByOrder.get(order.id);
    if (cost != null) { row.knownCosts += cost; row.ordersWithCost += 1; }
    campaignShopifyMap.set(key, row);
  }
  const creativeIntelligence = analyzeCreativePerformance(metaAds);
  return { connections, spend, metaAds, metaAttribution, creativeIntelligence, days, attributionWindow, metaConnected: url.searchParams.get("metaConnected") === "1", shopifyTotalOrders, shopifyTotalRevenue, shopifyMetaOrders, shopifyMetaRevenue, shopifyNewCustomers, campaignShopifyRows: [...campaignShopifyMap.values()], shopCurrency, reconciliationCapped: shopifyTotalOrders >= 10000 && hasMoreOrders };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const form = await request.formData();
  const intent = String(form.get("intent") || "");
  if (intent === "analyze") requireAutomateEntitlement(await hasActiveAutomateSubscription(admin));
  if (intent === "analyze") {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) return { ok: false, message: "AI recommendations need GEMINI_API_KEY configured in the Preview environment. Rule-based alerts remain available below.", intent: "analyze" as const };
    const rows = await prisma.metaAdInsightDaily.findMany({ where: { shop: session.shop, spendDate: { gte: new Date(Date.now() - 14 * 86400000) } }, orderBy: { spendDate: "desc" }, take: 500 });
    const context = rows.map((r) => ({ ad: r.adName, campaign: r.campaignName, date: r.spendDate.toISOString().slice(0, 10), spend: r.spend, impressions: r.impressions, clicks: r.clicks, ctr: r.ctr, frequency: r.frequency, purchases: r.purchases, purchaseValue: r.purchaseValue, roas: r.purchaseRoas, currency: r.currency }));
    const response = await fetch("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent", { method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey }, body: JSON.stringify({ systemInstruction: { parts: [{ text: "You are ProfitPilot's cautious Meta Ads analyst. Identify creative fatigue and budget opportunities only from the supplied daily ad metrics. Distinguish Meta-attributed results from Shopify orders. Do not invent missing data, promise outcomes, or execute changes. Give up to five ranked recommendations with evidence and a low-risk next step. Never recommend increasing spend when evidence is insufficient." }] }, contents: [{ role: "user", parts: [{ text: JSON.stringify(context) }] }], generationConfig: { temperature: 0.2, maxOutputTokens: 900 } }) });
    if (!response.ok) return { ok: false, message: "Gemini could not analyze Meta data. Check the API key and usage limits.", intent: "analyze" as const };
    const result = await response.json() as any;
    const answer = (result.candidates?.[0]?.content?.parts || []).map((part: any) => part.text || "").join("\n").trim();
    return { ok: Boolean(answer), message: answer || "Gemini returned no recommendations.", intent: "analyze" as const };
  }
  if (intent === "sync") {
    const id = String(form.get("id") || "");
    const connections = await prisma.adPlatformConnection.findMany({
      where: { shop: session.shop, status: "connected", ...(id ? { id } : { provider: "meta" }) }
    });
    let rows = 0;
    const errors: string[] = [];
    for (const connection of connections) {
      try { rows += await syncProvider(connection); }
      catch (error) {
        const message = error instanceof Error ? error.message : "Meta sync failed";
        errors.push(`${connection.accountName || connection.externalAccountId}: ${message}`);
        await prisma.adPlatformConnection.updateMany({ where: { id: connection.id, shop: session.shop }, data: { lastError: message } });
      }
    }
    return { ok: errors.length === 0, message: `Updated ${rows} campaign/ad daily records.${errors.length ? " " + errors.join(" · ") : ""}`, intent: "sync" as const };
  }
  return { ok: false, message: "Unknown action.", intent: "unknown" as const };
};

function money(value: number, currency: string) {
  try { return new Intl.NumberFormat(undefined, { style: "currency", currency, maximumFractionDigits: 2 }).format(value); }
  catch { return value.toFixed(2) + " " + currency; }
}
export default function AdsConnections() {
  const { connections, spend, metaAds, metaAttribution, creativeIntelligence, days, attributionWindow, metaConnected, shopifyTotalOrders, shopifyTotalRevenue, shopifyMetaOrders, shopifyMetaRevenue, shopifyNewCustomers, campaignShopifyRows, shopCurrency, reconciliationCapped } = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const metaConnections = connections.filter((item) => item.provider === "meta");
  const totalsByCurrency = new Map<string, { spend: number; purchases: number; value: number }>();
  for (const row of metaAds) {
    const total = totalsByCurrency.get(row.currency) || { spend: 0, purchases: 0, value: 0 };
    total.spend += row.spend; total.purchases += row.purchases; total.value += row.purchaseValue;
    totalsByCurrency.set(row.currency, total);
  }
  const storeCurrencyMetaSpend = metaAds.filter((row) => row.currency === shopCurrency).reduce((sum, row) => sum + row.spend, 0);
  const blendedMer = storeCurrencyMetaSpend > 0 ? shopifyTotalRevenue / storeCurrencyMetaSpend : null;
  const blendedNewCustomerCost = shopifyNewCustomers > 0 && storeCurrencyMetaSpend > 0 ? storeCurrencyMetaSpend / shopifyNewCustomers : null;
  const windowPurchases = metaAttribution.reduce((sum, row) => sum + row.purchases, 0);
  const windowRevenue = metaAttribution.reduce((sum, row) => sum + row.purchaseValue, 0);
  const daily = new Map<string, { spend: number; value: number; impressions: number; clicks: number }>();
  for (const row of metaAds) {
    const key = row.spendDate.toISOString().slice(0, 10);
    const point = daily.get(key) || { spend: 0, value: 0, impressions: 0, clicks: 0 };
    point.spend += row.spend; point.value += row.purchaseValue; point.impressions += row.impressions; point.clicks += row.clicks;
    daily.set(key, point);
  }
  const trend = [...daily.entries()].sort((a, b) => a[0].localeCompare(b[0])).slice(-14);
  const maxTrend = Math.max(1, ...trend.flatMap(([, v]) => [v.spend, v.value]));
  const chartPoints = (key: "spend" | "value") => trend.map(([, v], i) => (trend.length < 2 ? 0 : i / (trend.length - 1) * 560) + "," + (110 - v[key] / maxTrend * 100)).join(" ");
  // Keep ad identities isolated by account and currency: Meta ad IDs can overlap across accounts.
  const creativeByAd = new Map<string, any>();
  for (const row of metaAds) {
    const creativeKey = `${row.externalAccountId}::${row.currency}::${row.adId}`;
    const prior = creativeByAd.get(creativeKey);
    if (!prior) creativeByAd.set(creativeKey, { ...row, creativeKey, totalSpend: row.spend, totalImpressions: row.impressions, totalClicks: row.clicks, totalPurchases: row.purchases, totalPurchaseValue: row.purchaseValue });
    else {
      prior.totalSpend += row.spend; prior.totalImpressions += row.impressions; prior.totalClicks += row.clicks; prior.totalPurchases += row.purchases; prior.totalPurchaseValue += row.purchaseValue;
      if (row.spendDate > prior.spendDate) Object.assign(prior, { ...row, creativeKey, totalSpend: prior.totalSpend, totalImpressions: prior.totalImpressions, totalClicks: prior.totalClicks, totalPurchases: prior.totalPurchases, totalPurchaseValue: prior.totalPurchaseValue });
    }
  }
  const benchmarkRows = [...creativeByAd.values()].filter((row) => row.totalImpressions >= 1000 && row.totalSpend > 0);
  const median = (values: number[]) => { const sorted = [...values].sort((a, b) => a - b); if (!sorted.length) return 0; const mid = Math.floor(sorted.length / 2); return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2; };
  const accountMedianCtr = median(benchmarkRows.map((row) => row.totalImpressions > 0 ? row.totalClicks / row.totalImpressions * 100 : 0));
  const accountMedianRoas = median(benchmarkRows.map((row) => row.totalSpend > 0 ? row.totalPurchaseValue / row.totalSpend : 0));
  const creativeCards = [...creativeByAd.values()].filter((row) => row.creativeThumbnailUrl || row.creativeImageUrl || row.creativeVideoId || row.creativeTitle || row.creativeBody).sort((a, b) => b.totalSpend - a.totalSpend).slice(0, 8).map((row) => {
    const ctr = row.totalImpressions > 0 ? row.totalClicks / row.totalImpressions * 100 : 0;
    const roas = row.totalSpend > 0 ? row.totalPurchaseValue / row.totalSpend : 0;
    let benchmarkLabel = "Insufficient data";
    let benchmarkNote = "Collect at least 1,000 impressions and some spend before comparing this creative with your account median.";
    if (row.totalImpressions >= 1000 && row.totalSpend > 0 && benchmarkRows.length >= 2) {
      if (ctr >= accountMedianCtr * 1.15 && roas >= accountMedianRoas * 1.1) { benchmarkLabel = "Above account median"; benchmarkNote = "CTR and reported ROAS are both stronger than your connected-account creative median. Validate Shopify contribution margin before scaling."; }
      else if (ctr >= accountMedianCtr * 1.15 && roas < accountMedianRoas) { benchmarkLabel = "Clicks without conversion strength"; benchmarkNote = "CTR is above your account median but reported ROAS is below it. Review landing-page relevance, offer and conversion quality."; }
      else if (ctr < accountMedianCtr * 0.8 && roas < accountMedianRoas * 0.8) { benchmarkLabel = "Below account median"; benchmarkNote = "CTR and reported ROAS are both below your account median. Consider a new hook or creative angle."; }
      else { benchmarkLabel = "Mixed account signals"; benchmarkNote = "This creative is near or mixed against your account median. Compare by audience, placement and campaign objective."; }
    }
    return { ...row, accountMedianCtr, accountMedianRoas, benchmarkLabel, benchmarkNote };
  });
  // Compare actual calendar windows, not merely the last 7 rows (which may omit zero-delivery days).
  const fatigue = [...creativeByAd.values()].flatMap((row) => {
    const adRows = metaAds.filter((item) => item.adId === row.adId && item.externalAccountId === row.externalAccountId && item.currency === row.currency);
    if (!adRows.length) return [];
    const latestDay = adRows.reduce((latest, item) => Math.max(latest, Date.UTC(item.spendDate.getUTCFullYear(), item.spendDate.getUTCMonth(), item.spendDate.getUTCDate())), 0);
    const recentStart = latestDay - 6 * 86400000;
    const previousStart = latestDay - 13 * 86400000;
    const summarize = (start: number, end: number) => {
      const rows = adRows.filter((item) => {
        const day = Date.UTC(item.spendDate.getUTCFullYear(), item.spendDate.getUTCMonth(), item.spendDate.getUTCDate());
        return day >= start && day <= end;
      });
      const impressions = rows.reduce((sum, item) => sum + item.impressions, 0);
      const clicks = rows.reduce((sum, item) => sum + item.clicks, 0);
      const spend = rows.reduce((sum, item) => sum + item.spend, 0);
      const purchases = rows.reduce((sum, item) => sum + item.purchases, 0);
      const frequencyWeight = rows.reduce((sum, item) => sum + (item.frequency || 0) * item.impressions, 0);
      return { impressions, clicks, spend, purchases, ctr: impressions ? clicks / impressions : 0, cpm: impressions ? spend / impressions * 1000 : 0, cpa: purchases ? spend / purchases : 0, frequency: impressions ? frequencyWeight / impressions : 0 };
    };
    const previous = summarize(previousStart, recentStart - 86400000);
    const recent = summarize(recentStart, latestDay);
    if (previous.impressions < 1000 || recent.impressions < 1000 || previous.spend <= 0 || recent.spend <= 0) return [];
    const signals: string[] = [];
    if (recent.frequency >= 2.5 && previous.ctr > 0 && recent.ctr <= previous.ctr * 0.8) signals.push(`frequency ${recent.frequency.toFixed(1)} with CTR down ${((1 - recent.ctr / previous.ctr) * 100).toFixed(0)}% week over week`);
    if (previous.cpm > 0 && recent.cpm >= previous.cpm * 1.25 && previous.ctr > 0 && recent.ctr < previous.ctr) signals.push(`CPM up ${((recent.cpm / previous.cpm - 1) * 100).toFixed(0)}% while CTR declined`);
    if (previous.purchases >= 3 && recent.purchases >= 3 && recent.cpa >= previous.cpa * 1.25) signals.push(`cost per purchase up ${((recent.cpa / previous.cpa - 1) * 100).toFixed(0)}%`);
    if (!signals.length) return [];
    return [{ id: row.adId, title: row.adName, note: "Possible creative fatigue (diagnostic, not proof): " + signals.join("; ") + ". Compare audience, placements and Shopify-confirmed orders before replacing the ad." }];
  }).slice(0, 8);
  const shopifyCampaignByName = new Map(campaignShopifyRows.map((row) => [row.campaign.toLowerCase(), row]));
  const campaignNameIdentities = new Map<string, Set<string>>();
  for (const row of metaAds) {
    const key = (row.campaignName || "").trim().toLowerCase();
    const identity = `${row.externalAccountId}::${row.campaignId || row.campaignName || ""}`;
    if (key && identity) {
      const identities = campaignNameIdentities.get(key) || new Set<string>();
      identities.add(String(identity));
      campaignNameIdentities.set(key, identities);
    }
  }
  const byCampaign = new Map<string, any>();
  const byAdSet = new Map<string, any>();
  const byAd = new Map<string, any>();
  for (const row of metaAds) {
    const groups = [
      [byCampaign, row.campaignId || row.campaignName, row.campaignName || "Unnamed campaign"],
      [byAdSet, row.adSetId || row.adSetName, row.adSetName || "Unnamed ad set"],
      [byAd, row.adId, row.adName || row.adId]
    ] as const;
    for (const [map, key, name] of groups) {
      if (!key) continue;
      const groupedKey = `${row.externalAccountId}::${row.currency}::${String(key)}`;
      const item = map.get(groupedKey) || { id: groupedKey, name: `${name} · ${row.currency}`, spend: 0, impressions: 0, clicks: 0, linkClicks: 0, purchases: 0, purchaseValue: 0, currency: row.currency };
      item.spend += row.spend; item.impressions += row.impressions; item.clicks += row.clicks;
      item.linkClicks += row.linkClicks; item.purchases += row.purchases; item.purchaseValue += row.purchaseValue;
      if (map === byCampaign) {
        const campaignNameKey = String(name).trim().toLowerCase();
        const shopifyMatch = row.currency === shopCurrency && campaignNameIdentities.get(campaignNameKey)?.size === 1 ? shopifyCampaignByName.get(campaignNameKey) : undefined;
        if (shopifyMatch) Object.assign(item, { shopifyRevenue: shopifyMatch.revenue, shopifyOrders: shopifyMatch.orders, knownOrderCosts: shopifyMatch.knownCosts, ordersWithKnownCosts: shopifyMatch.ordersWithCost, estimatedContribution: shopifyMatch.revenue - shopifyMatch.knownCosts - item.spend, contributionRoas: item.spend > 0 ? (shopifyMatch.revenue - shopifyMatch.knownCosts - item.spend) / item.spend : null });
      }
      map.set(groupedKey, item);
    }
  }
  const entityTrend = (entity: any, kind: "campaign" | "adset") => {
    const sourceRows = metaAds.filter((row) => {
      const key = kind === "campaign" ? (row.campaignId || row.campaignName) : (row.adSetId || row.adSetName);
      return `${row.externalAccountId}::${row.currency}::${String(key)}` === entity.id;
    });
    const byDate = new Map<string, { spend: number; value: number }>();
    for (const row of sourceRows) {
      const date = row.spendDate.toISOString().slice(0, 10);
      const point = byDate.get(date) || { spend: 0, value: 0 };
      point.spend += row.spend; point.value += row.purchaseValue; byDate.set(date, point);
    }
    const values = [...byDate.entries()].sort((a, b) => a[0].localeCompare(b[0]));
    const max = Math.max(1, ...values.flatMap(([, point]) => [point.spend, point.value]));
    const points = (field: "spend" | "value") => values.map(([, point], index) => `${values.length < 2 ? 0 : index / (values.length - 1) * 260},${75 - point[field] / max * 65}`).join(" ");
    return { values, spend: points("spend"), revenue: points("value") };
  };
  const budgetIdeas = [...byCampaign.values()].flatMap((row: any) => row.spend > 0 && row.purchaseValue > 0 && row.purchaseValue / row.spend >= 2.5 ? [{ id: row.id, name: row.name, note: "Strong reported ROAS of " + (row.purchaseValue / row.spend).toFixed(2) + "x. Consider a controlled 10% budget test only after checking Shopify-confirmed orders and margin." }] : row.spend > 0 && row.purchaseValue / row.spend < 1 ? [{ id: row.id, name: row.name, note: "Reported ROAS is below 1.0x. Review conversion tracking, contribution margin and creative before continuing to scale." }] : []).slice(0, 5);
  const topCampaignTrends = [...byCampaign.values()].sort((a, b) => b.spend - a.spend).slice(0, 3);
  const topAdSetTrends = [...byAdSet.values()].sort((a, b) => b.spend - a.spend).slice(0, 3);
  const renderRows = (map: Map<string, any>) => [...map.values()].sort((a, b) => b.spend - a.spend).slice(0, 100).map((row) =>
    <s-table-row key={row.id}><s-table-cell>{row.name}</s-table-cell><s-table-cell>{money(row.spend, row.currency)}</s-table-cell>
      <s-table-cell>{row.impressions.toLocaleString()}</s-table-cell><s-table-cell>{row.clicks.toLocaleString()}</s-table-cell>
      <s-table-cell>{row.purchases.toFixed(0)}</s-table-cell><s-table-cell>{money(row.purchaseValue, row.currency)}</s-table-cell>
      <s-table-cell>{row.spend > 0 ? (row.purchaseValue / row.spend).toFixed(2) + "x" : "—"}</s-table-cell>
      <s-table-cell>{row.impressions > 0 ? (row.clicks / row.impressions * 100).toFixed(2) + "%" : "—"}</s-table-cell>
      <s-table-cell>{row.clicks > 0 ? money(row.spend / row.clicks, row.currency) : "—"}</s-table-cell>
    </s-table-row>);
  const table = (map: Map<string, any>) => <s-table><s-table-header-row><s-table-header>Name</s-table-header><s-table-header>Spend</s-table-header><s-table-header>Impressions</s-table-header><s-table-header>Clicks</s-table-header><s-table-header>Purchases</s-table-header><s-table-header>Purchase value</s-table-header><s-table-header>ROAS</s-table-header><s-table-header>CTR</s-table-header><s-table-header>CPC</s-table-header></s-table-header-row>{renderRows(map)}</s-table>;
  const campaignProfitRows = [...byCampaign.values()].filter((row) => row.shopifyRevenue != null).sort((a, b) => b.estimatedContribution - a.estimatedContribution);
  return <s-page heading="Meta Ads analytics">
    <s-section>
      <s-paragraph>Connect Meta once to discover every ad account you can access. ProfitPilot imports daily campaign and ad insights, then groups ad results into campaign, ad-set and ad views. Meta-attributed purchase value and ROAS are reported separately from Shopify-reconciled profit.</s-paragraph>
      {metaConnected && <s-banner tone="success">Meta connected. Ad accounts were discovered and saved.</s-banner>}
      {result && <s-banner tone={result.ok ? "success" : "critical"}>{result.message}</s-banner>}
      <s-stack direction="inline" gap="small">
        <s-button href="/app/ads?range=7" variant={days === 7 ? "primary" : "secondary"}>7 days</s-button>
        <s-button href="/app/ads?range=30" variant={days === 30 ? "primary" : "secondary"}>30 days</s-button>
        <s-button href="/app/ads?range=90" variant={days === 90 ? "primary" : "secondary"}>90 days</s-button>
        <s-button href="/auth/ads/meta/start" variant="primary">Connect / refresh Meta</s-button>
      </s-stack>
    </s-section>
    <s-section heading="Connected Meta ad accounts">
      {metaConnections.length === 0 ? <s-banner tone="warning">No Meta ad accounts connected yet. Connect Meta to discover the accounts available to your Facebook user.</s-banner> :
        metaConnections.map((connection) => <s-box key={connection.id} padding="base" border="base" borderRadius="base">
          <s-stack direction="inline" alignItems="center" justifyContent="space-between">
            <s-stack direction="block" gap="none"><s-text type="strong">{connection.accountName || connection.externalAccountId}</s-text><s-text>{connection.externalAccountId}</s-text><s-text>Last sync: {connection.lastSyncedAt ? new Date(connection.lastSyncedAt).toLocaleString() : "Never"}</s-text></s-stack>
            <Form method="post"><input type="hidden" name="intent" value="sync"/><input type="hidden" name="id" value={connection.id}/><s-button type="submit">Sync this account</s-button></Form>
          </s-stack>
          {connection.lastError && <s-banner tone="critical">{connection.lastError}</s-banner>}
        </s-box>)}
      {metaConnections.length > 1 && <Form method="post"><input type="hidden" name="intent" value="sync"/><s-button variant="primary" type="submit">Sync all Meta accounts</s-button></Form>}
    </s-section>
    <s-section heading="Other advertising platforms">
      {connections.filter((connection) => connection.provider !== "meta").length === 0 ?
        <s-paragraph>Google Ads and other supported advertising networks can be connected separately when their developer credentials are configured.</s-paragraph> :
        connections.filter((connection) => connection.provider !== "meta").map((connection) => <s-section key={connection.id} heading={`${connection.provider.toUpperCase()} · ${connection.accountName || connection.externalAccountId || "Account"}`}>
          <s-text>Last sync: {connection.lastSyncedAt ? new Date(connection.lastSyncedAt).toLocaleString() : "Never"}</s-text>
          {connection.lastError && <s-banner tone="critical">{connection.lastError}</s-banner>}
          <Form method="post"><input type="hidden" name="intent" value="sync"/><input type="hidden" name="id" value={connection.id}/><s-button type="submit">Sync this account</s-button></Form>
        </s-section>)}
      <s-button href="/auth/ads/google/start">Connect Google Ads</s-button>
    </s-section>
    <s-section heading="Meta performance overview">
      <s-grid gridTemplateColumns="repeat(2,minmax(0,1fr))" gap="base">
        {[...totalsByCurrency.entries()].map(([code, total]) => <s-grid-item key={code}>
          <s-section heading={`Meta totals · ${code}`}>
            <s-heading>{money(total.spend, code)} ad spend</s-heading>
            <s-text>{total.purchases.toFixed(0)} reported purchases · {money(total.value, code)} purchase value · {total.spend > 0 ? (total.value / total.spend).toFixed(2) + "x ROAS" : "ROAS —"}</s-text>
          </s-section>
        </s-grid-item>)}
      </s-grid>
      <s-text>Last {days} days · currencies are kept separate; no currency conversion is applied.</s-text>
      <s-stack direction="inline" gap="small">
        {["1d_click", "7d_click", "1d_view", "7d_view"].map((window) => <s-button key={window} href={"/app/ads?range=" + days + "&window=" + window} variant={attributionWindow === window ? "primary" : "secondary"}>{window.replace("_", " ")}</s-button>)}
      </s-stack>
      <s-paragraph>Selected Meta attribution window: {attributionWindow}. These results are separate from Shopify's own order attribution.</s-paragraph>
      <s-grid gridTemplateColumns="repeat(3,minmax(0,1fr))" gap="base">
        <s-grid-item><s-section heading="Blended MER"><s-heading>{blendedMer === null ? "—" : blendedMer.toFixed(2) + "x"}</s-heading><s-text>Shopify store revenue ÷ Meta spend in {shopCurrency}</s-text></s-section></s-grid-item>
        <s-grid-item><s-section heading="Blended spend per new customer"><s-heading>{blendedNewCustomerCost === null ? "—" : money(blendedNewCustomerCost, shopCurrency)}</s-heading><s-text>Meta spend ÷ first-time Shopify customers</s-text></s-section></s-grid-item>
        <s-grid-item><s-section heading="First-time customers"><s-heading>{shopifyNewCustomers.toLocaleString()}</s-heading><s-text>Customers whose first order is in this period</s-text></s-section></s-grid-item>
      </s-grid>
      <s-paragraph>These are blended efficiency indicators, not causal Meta attribution. Meta spend is included only for the store currency; first-time customers may have come from organic, email or other channels.</s-paragraph>
      <s-grid gridTemplateColumns="repeat(2,minmax(0,1fr))" gap="base">
        <s-grid-item><s-section heading="Meta-attributed purchases"><s-heading>{windowPurchases.toFixed(0)}</s-heading><s-text>{money(windowRevenue, metaAttribution[0]?.currency || "USD")} attributed value</s-text></s-section></s-grid-item>
        <s-grid-item><s-section heading="Shopify orders with Meta source signals"><s-heading>{shopifyMetaOrders.toLocaleString()}</s-heading><s-text>{money(shopifyMetaRevenue, shopCurrency)} Shopify order revenue</s-text></s-section></s-grid-item>
      </s-grid>
      <s-paragraph>Comparison only: Meta uses its selected click/view attribution window; Shopify source signals use order landing-page UTM, referrer and source fields. They are different attribution methods, not a one-to-one order match. Shopify orders scanned: {shopifyTotalOrders.toLocaleString()} · total Shopify revenue: {money(shopifyTotalRevenue, shopCurrency)}.</s-paragraph>
      {reconciliationCapped && <s-banner tone="warning">Shopify comparison reached the 10,000-order safety limit; the Shopify totals shown are partial.</s-banner>}
      {metaAds.length === 0 ? <s-banner tone="info">No Meta insights have been synced for this period yet.</s-banner> : <></>}
    </s-section>
    <s-section heading="Daily performance trends">
      {trend.length < 2 ? <s-banner tone="info">Sync at least two days of Meta data to see a trend chart.</s-banner> : <svg viewBox="0 0 580 130" width="100%" role="img" aria-label="Daily ad spend and attributed purchase value trend">
        <line x1="10" y1="110" x2="570" y2="110" stroke="currentColor" opacity=".25" />
        <polyline points={chartPoints("spend")} fill="none" stroke="#2563eb" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        <polyline points={chartPoints("value")} fill="none" stroke="#16a34a" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
      </svg>}
      <s-text>Blue: ad spend · Green: Meta-attributed purchase value · last 14 available days. These are daily totals and should be read within the same currency.</s-text>
    </s-section>
    <s-section heading="Campaign and ad-set trends">
      <s-paragraph>Daily spend and Meta-attributed purchase value for the highest-spend campaigns and ad sets in the selected period.</s-paragraph>
      <s-grid gridTemplateColumns="repeat(2,minmax(0,1fr))" gap="base">
        <s-grid-item><s-section heading="Top campaign trends">
          {topCampaignTrends.length === 0 ? <s-text>No campaign trend data yet.</s-text> : topCampaignTrends.map((entity) => { const series = entityTrend(entity, "campaign"); return <s-box key={entity.id} border="base" borderRadius="base" padding="base">
            <s-text type="strong">{entity.name}</s-text>
            {series.values.length > 1 ? <svg viewBox="0 0 280 85" width="100%" role="img" aria-label={entity.name + " daily spend and purchase value trend"}><polyline points={series.spend} fill="none" stroke="#2563eb" strokeWidth="2.5"/><polyline points={series.revenue} fill="none" stroke="#16a34a" strokeWidth="2.5"/></svg> : <s-text>Need at least two daily records for a trend.</s-text>}
            <s-text>{money(entity.spend, entity.currency)} spend · {money(entity.purchaseValue, entity.currency)} Meta value</s-text>
          </s-box>; })}
        </s-section></s-grid-item>
        <s-grid-item><s-section heading="Top ad-set trends">
          {topAdSetTrends.length === 0 ? <s-text>No ad-set trend data yet.</s-text> : topAdSetTrends.map((entity) => { const series = entityTrend(entity, "adset"); return <s-box key={entity.id} border="base" borderRadius="base" padding="base">
            <s-text type="strong">{entity.name}</s-text>
            {series.values.length > 1 ? <svg viewBox="0 0 280 85" width="100%" role="img" aria-label={entity.name + " daily spend and purchase value trend"}><polyline points={series.spend} fill="none" stroke="#2563eb" strokeWidth="2.5"/><polyline points={series.revenue} fill="none" stroke="#16a34a" strokeWidth="2.5"/></svg> : <s-text>Need at least two daily records for a trend.</s-text>}
            <s-text>{money(entity.spend, entity.currency)} spend · {money(entity.purchaseValue, entity.currency)} Meta value</s-text>
          </s-box>; })}
        </s-section></s-grid-item>
      </s-grid>
      <s-text>Blue: spend · Green: Meta-attributed purchase value. Trends are kept within each account currency.</s-text>
    </s-section>
    <s-section heading="Creative previews and comparisons">
      {creativeCards.length === 0 ? <s-banner tone="info">Creative previews appear after the next Meta sync retrieves ad creative details. Meta may restrict some previews by permission or creative type.</s-banner> :
        <s-grid gridTemplateColumns="repeat(2,minmax(0,1fr))" gap="base">
          {creativeCards.map((row) => <s-grid-item key={row.creativeKey}><s-box border="base" borderRadius="base" padding="base">
            {(row.creativeThumbnailUrl || row.creativeImageUrl) && <img src={row.creativeThumbnailUrl || row.creativeImageUrl || ""} alt={row.creativeTitle || row.adName} style={{ width: "100%", maxHeight: 180, objectFit: "contain" }} />}
            <s-text type="strong">{row.creativeTitle || row.adName}</s-text>
            {row.creativeBody && <s-paragraph>{row.creativeBody.slice(0, 180)}</s-paragraph>}
            <s-text>Period spend {money(row.totalSpend, row.currency)} · CTR {row.totalImpressions > 0 ? (row.totalClicks / row.totalImpressions * 100).toFixed(2) + "%" : "—"} · ROAS {row.totalSpend > 0 ? (row.totalPurchaseValue / row.totalSpend).toFixed(2) + "x" : "—"} · {row.totalPurchases.toFixed(0)} Meta purchases</s-text>
            <s-badge tone={row.benchmarkLabel === "Above account median" ? "success" : row.benchmarkLabel === "Below account median" ? "critical" : "info"}>{row.benchmarkLabel}</s-badge>
            <s-text>{row.benchmarkNote} Account median CTR: {row.accountMedianCtr.toFixed(2)}% · median reported ROAS: {row.accountMedianRoas.toFixed(2)}x.</s-text>
            {row.frequency != null && <s-text>Frequency: {row.frequency.toFixed(2)} · Quality: {row.qualityRanking || "Not provided"} · Engagement: {row.engagementRateRanking || "Not provided"} · Conversion: {row.conversionRateRanking || "Not provided"}</s-text>}
            {row.creativeVideoId && <s-text>Video creative ID: {row.creativeVideoId}</s-text>}
          </s-box></s-grid-item>)}
        </s-grid>}
    </s-section>
    <s-section heading="Creative fatigue and budget recommendations">
      {fatigue.length === 0 && budgetIdeas.length === 0 ? <s-paragraph>Recommendations will appear after enough daily data is collected. Fatigue signals need at least 14 daily records per ad.</s-paragraph> : <></>}
      {fatigue.map((item) => <s-banner key={item.id + item.title} tone="warning">{item.title}: {item.note}</s-banner>)}
      {budgetIdeas.map((item) => <s-banner key={item.id} tone="info">{item.name}: {item.note}</s-banner>)}
      <Form method="post"><input type="hidden" name="intent" value="analyze" /><s-button type="submit">Generate AI recommendations</s-button></Form>
      {result?.message && result.intent === "analyze" ? <s-banner tone={result.ok ? "success" : "warning"}>{result.message}</s-banner> : <></>}
      <s-text>Recommendations are advisory only on this reporting page. Approved campaign pauses are managed separately in the AI Operator; ProfitPilot does not automatically change budgets.</s-text>
    </s-section>
    <s-section heading="Account-normalized creative intelligence">
      <s-paragraph>Benchmarks are calculated independently for each connected ad account and currency. A comparison requires at least three eligible creatives, with 1,000 impressions and positive spend each. These are internal account benchmarks, not industry benchmarks.</s-paragraph>
      {creativeIntelligence.benchmarks.length === 0 ? <s-banner tone="info">No creative benchmark data is available for this period.</s-banner> : creativeIntelligence.benchmarks.map((benchmark) => <s-box key={benchmark.groupKey} border="base" borderRadius="base" padding="base">
        <s-text type="strong">{benchmark.accountId} · {benchmark.currency}</s-text>
        <s-text>{benchmark.eligibleCreatives} eligible creatives · median CTR {benchmark.medianCtr.toFixed(2)}% · median CPM {money(benchmark.medianCpm, benchmark.currency)} · median CPA {benchmark.medianCpa ? money(benchmark.medianCpa, benchmark.currency) : "—"} · median reported ROAS {benchmark.medianRoas.toFixed(2)}x</s-text>
      </s-box>)}
      {creativeIntelligence.comparisons.length > 0 && <s-table>
        <s-table-header-row><s-table-header>Creative</s-table-header><s-table-header>Account / currency</s-table-header><s-table-header>Spend</s-table-header><s-table-header>CTR</s-table-header><s-table-header>Reported ROAS</s-table-header><s-table-header>Benchmark</s-table-header></s-table-header-row>
        {creativeIntelligence.comparisons.slice(0, 20).map((row) => <s-table-row key={row.key}><s-table-cell>{row.adName}</s-table-cell><s-table-cell>{row.accountId} · {row.currency}</s-table-cell><s-table-cell>{money(row.spend, row.currency)}</s-table-cell><s-table-cell>{row.ctr.toFixed(2)}%</s-table-cell><s-table-cell>{row.roas == null ? "—" : row.roas.toFixed(2) + "x"}</s-table-cell><s-table-cell>{row.label}</s-table-cell></s-table-row>)}
      </s-table>}
      {creativeIntelligence.fatigue.map((item) => <s-banner key={item.key} tone="warning">{item.adName} · {item.currency}: {item.severity === "high" ? "Multiple fatigue signals" : "Watch"} — {item.signals.join("; ")}. Compare delivery mix and Shopify-confirmed contribution before changing the ad.</s-banner>)}
    </s-section>
    <s-section heading="Campaign performance">{table(byCampaign)}</s-section>
    <s-section heading="UTM-matched campaign contribution">
      <s-paragraph>Meta-source Shopify orders are matched to Meta campaigns only when utm_campaign exactly matches a unique Meta campaign name (case-insensitive). Product subtotal is used as revenue. Contribution subtracts synced Meta spend and known order-line costs plus directly linked expenses. It is an estimate: refunded quantities, missing COGS, indirect fees and non-Meta channels may be incomplete. Unmatched UTM names are not force-matched.</s-paragraph>
      {campaignProfitRows.length === 0 ? <s-banner tone="info">No exact campaign-name UTM matches found. Add consistent utm_campaign values to landing-page URLs to enable this report.</s-banner> : <s-table><s-table-header-row><s-table-header>Campaign</s-table-header><s-table-header>Shopify orders</s-table-header><s-table-header>Shopify revenue</s-table-header><s-table-header>Known costs</s-table-header><s-table-header>Meta spend</s-table-header><s-table-header>Estimated contribution</s-table-header><s-table-header>Cost coverage</s-table-header></s-table-header-row>{campaignProfitRows.map((row) => <s-table-row key={row.id}><s-table-cell>{row.name}</s-table-cell><s-table-cell>{row.shopifyOrders}</s-table-cell><s-table-cell>{money(row.shopifyRevenue, row.currency)}</s-table-cell><s-table-cell>{money(row.knownOrderCosts, row.currency)}</s-table-cell><s-table-cell>{money(row.spend, row.currency)}</s-table-cell><s-table-cell>{money(row.estimatedContribution, row.currency)}</s-table-cell><s-table-cell>{row.ordersWithKnownCosts}/{row.shopifyOrders} orders with cost data</s-table-cell></s-table-row>)}</s-table>}
    </s-section>
    <s-section heading="Ad set performance">{table(byAdSet)}</s-section>
    <s-section heading="Individual ad performance">{table(byAd)}</s-section>
  </s-page>;
}
