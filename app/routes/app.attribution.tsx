import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Form, useActionData, useLoaderData } from "react-router";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import prisma from "../db.server";

const ORDERS_QUERY = `#graphql
  query AttributionOrders($after: String, $query: String!) {
    orders(first: 100, after: $after, sortKey: CREATED_AT, reverse: true, query: $query) {
      edges { cursor node {
        id
        createdAt
        currentTotalPriceSet { shopMoney { amount currencyCode } }
        landingPageUrl
        referringSite
        sourceName
        customer { id }
      } }
      pageInfo { hasNextPage endCursor }
    }
    shop { currencyCode }
  }
`;

type CampaignRow = { key: string; channel: string; campaign: string; orders: number; revenue: number; customers: Set<string>; spend: number };
type MultiTouchRow = { key: string; channel: string; campaign: string; firstTouchRevenue: number; lastTouchRevenue: number; linearRevenue: number; attributedOrders: number; weightedOrders: number; touchpoints: number };
function readParams(value: string | null) {
  if (!value) return new URLSearchParams();
  try { return new URL(value).searchParams; } catch { return new URLSearchParams(value.startsWith("?") ? value.slice(1) : ""); }
}
function classify(source: string, medium: string, referrer: string) {
  const s = source.toLowerCase(); const m = medium.toLowerCase(); const r = referrer.toLowerCase();
  if (s.includes("facebook") || s.includes("instagram") || s === "meta") return "Meta";
  if (s.includes("google") || m.includes("cpc") || m.includes("ppc")) return "Google";
  if (s.includes("tiktok")) return "TikTok";
  if (s.includes("pinterest")) return "Pinterest";
  if (m.includes("email") || s.includes("klaviyo") || s.includes("mailchimp")) return "Email";
  if (m.includes("affiliate")) return "Affiliate";
  if (r.includes("facebook.com") || r.includes("instagram.com")) return "Meta";
  if (r.includes("google.")) return "Google";
  if (r.includes("tiktok.com")) return "TikTok";
  if (r.includes("pinterest.")) return "Pinterest";
  return source || referrer ? "Other identified" : "Unattributed";
}

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const form = await request.formData();
  if (form.get("intent") !== "save-attribution-weights") return { ok: false, message: "Unknown settings action." };
  const first = Number(form.get("firstTouchWeight"));
  const middle = Number(form.get("middleTouchWeight"));
  const last = Number(form.get("lastTouchWeight"));
  const values = [first, middle, last];
  if (values.some((value) => !Number.isInteger(value) || value < 0 || value > 100) || values.reduce((a, b) => a + b, 0) !== 100) {
    return { ok: false, message: "Enter whole-number weights between 0 and 100. The three weights must add up to exactly 100." };
  }
  const config = await prisma.attributionPixelConfig.findUnique({ where: { shop: session.shop } });
  if (!config) return { ok: false, message: "Install the storefront pixel before saving attribution weights." };
  await prisma.attributionPixelConfig.update({ where: { shop: session.shop }, data: { firstTouchWeight: first, middleTouchWeight: middle, lastTouchWeight: last } });
  return { ok: true, message: "Attribution weights saved." };
};

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const url = new URL(request.url);
  const raw = url.searchParams.get("range");
  const days = ["30", "90", "365"].includes(raw ?? "") ? Number(raw) : 90;
  const since = new Date(); since.setDate(since.getDate() - days);
  const query = `created_at:>=${since.toISOString()}`;
  const rows = new Map<string, CampaignRow>();
  let after: string | null = null; let hasNext = true; let orderCount = 0; let totalRevenue = 0; const orderRefs: Array<{ id: string; revenue: number; createdAt: Date }> = [];
  let currency = "USD";
  while (hasNext && orderCount < 10000) {
    const response: Response = await admin.graphql(ORDERS_QUERY, { variables: { after, query } });
    const body: any = await response.json();
    if (body.errors?.length) throw new Error(body.errors.map((e: any) => e.message).join("; "));
    currency = body.data?.shop?.currencyCode ?? currency;
    const connection: any = body.data?.orders;
    for (const edge of connection?.edges ?? []) {
      const order = edge.node; orderCount++;
      const revenue = Number(order.currentTotalPriceSet?.shopMoney?.amount ?? 0);
      totalRevenue += Number.isFinite(revenue) ? revenue : 0;
      orderRefs.push({ id: order.id, revenue: Number.isFinite(revenue) ? revenue : 0, createdAt: new Date(order.createdAt) });
      const landing = readParams(order.landingPageUrl);
      const source = landing.get("utm_source") ?? "";
      const medium = landing.get("utm_medium") ?? "";
      const campaign = landing.get("utm_campaign") ?? "";
      let referrer = order.referringSite ?? "";
      try { if (referrer) referrer = new URL(referrer).hostname.replace(/^www\./, ""); } catch { /* retain Shopify's raw referrer */ }
      const channel = classify(source, medium, referrer);
      const campaignName = campaign || (source ? `${source} (no campaign)` : channel === "Unattributed" ? "No UTM / referrer" : referrer || channel);
      const key = `${channel.toLowerCase()}::${campaignName.toLowerCase()}`;
      const row = rows.get(key) ?? { key, channel, campaign: campaignName, orders: 0, revenue: 0, customers: new Set<string>(), spend: 0 };
      row.orders++; row.revenue += Number.isFinite(revenue) ? revenue : 0;
      if (order.customer?.id) row.customers.add(order.customer.id);
      rows.set(key, row);
    }
    hasNext = Boolean(connection?.pageInfo?.hasNextPage);
    after = connection?.pageInfo?.endCursor ?? null;
    if (!after && hasNext) throw new Error("Attribution pagination stopped unexpectedly.");
  }
  const [spend, importedSpend, pixelConfig] = await Promise.all([prisma.marketingSpend.findMany({ where: { shop: session.shop, spendDate: { gte: since } } }), prisma.adSpendDaily.findMany({ where: { shop: session.shop, spendDate: { gte: since } } }), prisma.attributionPixelConfig.findUnique({ where: { shop: session.shop } })]);
  const touchpointsByOrder = new Map<string, any[]>();
  const touchpointSince = new Date(since); touchpointSince.setDate(touchpointSince.getDate() - 90);
  const orderIds = orderRefs.map((o) => o.id);
  for (let i = 0; i < orderIds.length; i += 300) {
    const batch = orderIds.slice(i, i + 300);
    const found = await prisma.attributionTouchpoint.findMany({ where: { shop: session.shop, orderId: { in: batch }, occurredAt: { gte: touchpointSince } }, orderBy: { occurredAt: "asc" } });
    for (const touch of found) { const list = touchpointsByOrder.get(touch.orderId!) ?? []; list.push(touch); touchpointsByOrder.set(touch.orderId!, list); }
  }
  const multiTouchMap = new Map<string, MultiTouchRow & { weightedRevenue: number }>();
  const journeyPathMap = new Map<string, { path: string; orders: number; revenue: number; conversionDays: number; touchCount: number }>();
  let journeyOrderCount = 0, totalJourneyDays = 0, totalJourneyTouches = 0;
  const weights = { first: pixelConfig?.firstTouchWeight ?? 40, middle: pixelConfig?.middleTouchWeight ?? 20, last: pixelConfig?.lastTouchWeight ?? 40 };
  for (const order of orderRefs) {
    // Only credit consented touchpoints that happened before the order and inside the 90-day lookback.
    const lookbackStart = new Date(order.createdAt.getTime() - 90 * 86400000);
    const journey = (touchpointsByOrder.get(order.id) ?? []).filter((touch) => touch.occurredAt >= lookbackStart && touch.occurredAt <= order.createdAt && touch.eventName !== "checkout_completed");
    const distinct = new Map<string, { channel: string; campaign: string }>();
    for (const touch of journey) {
      
      const channel = classify(touch.utmSource ?? "", touch.utmMedium ?? "", touch.referrer ?? "");
      const campaign = touch.utmCampaign || (touch.utmSource ? `${touch.utmSource} (no campaign)` : channel === "Unattributed" ? "Direct / unattributed" : touch.referrer || channel);
      const key = `${channel.toLowerCase()}::${campaign.toLowerCase()}`;
      if (!distinct.has(key)) distinct.set(key, { channel, campaign });
    }
    const touches = [...distinct.entries()];
    if (!touches.length) continue;
    const path = touches.map(([, item]) => item.channel + " · " + item.campaign).join(" → ");
    const firstEligibleTouch = journey[0];
    const conversionDays = firstEligibleTouch ? Math.max(0, (order.createdAt.getTime() - firstEligibleTouch.occurredAt.getTime()) / 86400000) : 0;
    const pathRow = journeyPathMap.get(path) || { path, orders: 0, revenue: 0, conversionDays: 0, touchCount: 0 };
    pathRow.orders += 1; pathRow.revenue += order.revenue; pathRow.conversionDays += conversionDays; pathRow.touchCount += journey.length;
    journeyPathMap.set(path, pathRow);
    journeyOrderCount += 1; totalJourneyDays += conversionDays; totalJourneyTouches += journey.length;
    const credit = order.revenue / touches.length;
    touches.forEach(([key, item], index) => {
      const row = multiTouchMap.get(key) ?? { key, channel: item.channel, campaign: item.campaign, firstTouchRevenue: 0, lastTouchRevenue: 0, linearRevenue: 0, weightedRevenue: 0, attributedOrders: 0, weightedOrders: 0, touchpoints: 0 };
      if (index === 0) row.firstTouchRevenue += order.revenue;
      if (index === touches.length - 1) row.lastTouchRevenue += order.revenue;
      row.linearRevenue += credit;
      const positionalWeights = touches.length === 1 ? [100] : touches.length === 2 ? [weights.first, weights.last] : [weights.first, ...Array(touches.length - 2).fill(weights.middle / (touches.length - 2)), weights.last];
      const weightTotal = positionalWeights.reduce((sum, value) => sum + value, 0);
      const weightedShare = weightTotal > 0 ? positionalWeights[index] / weightTotal : 1 / touches.length;
      row.weightedRevenue += order.revenue * weightedShare;
      row.attributedOrders += 1 / touches.length;
      row.weightedOrders += weightedShare;
      row.touchpoints += journey.length;
      multiTouchMap.set(key, row);
    });
  }
  const multiTouch = [...multiTouchMap.values()].sort((a, b) => b.linearRevenue - a.linearRevenue);
  const journeyPaths = [...journeyPathMap.values()].sort((a, b) => b.revenue - a.revenue).slice(0, 20).map((row) => ({ ...row, averageConversionDays: row.orders ? row.conversionDays / row.orders : 0, averageTouchpoints: row.orders ? row.touchCount / row.orders : 0 }));
  const spendByCampaign = new Map<string, number>();
  for (const entry of spend) {
    const channel = entry.channel.toLowerCase().replace(/ ads$/, "");
    const campaign = (entry.campaign ?? "").toLowerCase();
    const key = `${channel}::${campaign}`;
    spendByCampaign.set(key, (spendByCampaign.get(key) ?? 0) + entry.amount);
  }
  for (const entry of importedSpend) { if (entry.currency !== currency) continue; const channel = entry.provider; const campaign = entry.campaignName.toLowerCase(); const key = `${channel}::${campaign}`; spendByCampaign.set(key,(spendByCampaign.get(key)??0)+entry.spend); }
  for (const row of rows.values()) {
    const channelKey = row.channel.toLowerCase();
    const directKey = `${channelKey}::${row.campaign.toLowerCase()}`;
    const normalizedChannel = channelKey === "meta" ? "meta" : channelKey;
    row.spend = spendByCampaign.get(directKey) ?? spendByCampaign.get(`${normalizedChannel}::${row.campaign.toLowerCase()}`) ?? 0;
  }
  const campaigns = [...rows.values()].sort((a, b) => b.revenue - a.revenue).map(({ customers, ...row }) => ({ ...row, customers: customers.size, roas: row.spend > 0 ? row.revenue / row.spend : null }));
  const spendTotals = new Map<string, number>();
  for (const entry of spend) spendTotals.set(currency, (spendTotals.get(currency) ?? 0) + entry.amount);
  for (const entry of importedSpend) spendTotals.set(entry.currency, (spendTotals.get(entry.currency) ?? 0) + entry.spend);
  const spendTotalsByCurrency = [...spendTotals.entries()].map(([code, amount]) => ({ currency: code, amount }));
  return { days, currency, campaigns, multiTouch, journeyPaths, journeyOrderCount, averageJourneyDays: journeyOrderCount ? totalJourneyDays / journeyOrderCount : 0, averageJourneyTouchpoints: journeyOrderCount ? totalJourneyTouches / journeyOrderCount : 0, weights, pixelInstalled: Boolean(pixelConfig?.pixelId), touchpointCount: await prisma.attributionTouchpoint.count({ where: { shop: session.shop, occurredAt: { gte: since } } }), orderCount, totalRevenue, capped: orderCount >= 10000 && hasNext, spendTotalsByCurrency, importedSpendCount: importedSpend.length };
};
function money(value: number, currency: string) { return new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: 2 }).format(value); }
export default function AttributionReport() {
  const d = useLoaderData<typeof loader>();
  const actionResult = useActionData<typeof action>();
  const attributed = d.campaigns.filter((r) => r.channel !== "Unattributed").reduce((sum, r) => sum + r.revenue, 0);
  return <s-page heading="Marketing attribution">
    <s-section><s-paragraph>The report separates Shopify landing-page attribution from first-touch, last-touch and linear models based on consented storefront pixel journeys. Imported Meta, Google and TikTok spend remains matched by provider and campaign name; it is not platform-reported conversion attribution.</s-paragraph>
      <s-stack direction="inline" gap="small"><s-button href="/app/attribution?range=30" variant={d.days===30?"primary":"secondary"}>30 days</s-button><s-button href="/app/attribution?range=90" variant={d.days===90?"primary":"secondary"}>90 days</s-button><s-button href="/app/attribution?range=365" variant={d.days===365?"primary":"secondary"}>12 months</s-button></s-stack>
    </s-section>
    {d.capped && <s-section><s-banner tone="warning">The report reached the 10,000-order safety limit. Results may be incomplete.</s-banner></s-section>}
    <s-grid gridTemplateColumns="repeat(2, minmax(0, 1fr))" gap="base">
      <s-grid-item><s-section heading="Shopify order revenue"><s-heading>{money(d.totalRevenue,d.currency)}</s-heading><s-text>{d.orderCount.toLocaleString()} orders scanned</s-text></s-section></s-grid-item>
      <s-grid-item><s-section heading="Revenue with source signals"><s-heading>{money(attributed,d.currency)}</s-heading><s-text>{d.totalRevenue>0?(attributed/d.totalRevenue*100).toFixed(1):"0.0"}% of scanned revenue</s-text></s-section></s-grid-item>
      <s-grid-item><s-section heading="Recorded marketing spend"><s-heading>{d.spendTotalsByCurrency.length ? d.spendTotalsByCurrency.map((x) => money(x.amount,x.currency)).join(" · ") : money(0,d.currency)}</s-heading><s-text>Spend shown separately by currency; no currency conversion is applied</s-text></s-section></s-grid-item>
      <s-grid-item><s-section heading="Unattributed revenue"><s-heading>{money(d.campaigns.filter(r=>r.channel==="Unattributed").reduce((s,r)=>s+r.revenue,0),d.currency)}</s-heading><s-text>Orders without UTM or referrer information</s-text></s-section></s-grid-item>
    </s-grid>
    <s-section heading="Attribution weighting settings">
      {actionResult && <s-banner tone={actionResult.ok ? "success" : "critical"}>{actionResult.message}</s-banner>}
      <s-paragraph>Choose how much credit goes to the first, middle and final distinct campaign in each observed journey. Values must total 100%. A journey with one campaign receives 100%; with two campaigns, middle weight is unused and first/last weights are normalized.</s-paragraph>
      <Form method="post">
        <input type="hidden" name="intent" value="save-attribution-weights" />
        <s-stack direction="inline" gap="base" alignItems="end">
          <label>First touch (%) <input name="firstTouchWeight" type="number" min="0" max="100" defaultValue={d.weights.first} required /></label>
          <label>Middle touch (%) <input name="middleTouchWeight" type="number" min="0" max="100" defaultValue={d.weights.middle} required /></label>
          <label>Last touch (%) <input name="lastTouchWeight" type="number" min="0" max="100" defaultValue={d.weights.last} required /></label>
          <s-button variant="primary" type="submit">Save weights</s-button>
        </s-stack>
      </Form>
    </s-section>
    <s-section heading="Multi-touch attribution models">
      <s-paragraph>Based on consented Shopify storefront pixel events linked to completed orders. First-touch credits all revenue to the first distinct campaign in the observed journey; last-touch credits it to the last; linear divides revenue equally across distinct campaigns. Orders without a linked pixel journey are excluded from these model totals.</s-paragraph>
      {!d.pixelInstalled ? <s-banner tone="warning">Install the storefront tracking pixel to start collecting journeys. No multi-touch results are available until it is installed and receives consented events.</s-banner> : <s-text>{d.touchpointCount.toLocaleString()} touchpoints captured in this period.</s-text>}
      {d.multiTouch.length === 0 ? <s-paragraph>No completed orders with linked touchpoints in this period yet.</s-paragraph> : <s-table><s-table-header-row><s-table-header listSlot="primary">Channel / campaign</s-table-header><s-table-header>First-touch revenue</s-table-header><s-table-header>Last-touch revenue</s-table-header><s-table-header>Linear revenue</s-table-header><s-table-header>Weighted revenue</s-table-header><s-table-header>Linear order credit</s-table-header><s-table-header>Weighted order credit</s-table-header></s-table-header-row><s-table-body>{d.multiTouch.map((r) => <s-table-row key={r.key}><s-table-cell>{r.channel} · {r.campaign}</s-table-cell><s-table-cell>{money(r.firstTouchRevenue,d.currency)}</s-table-cell><s-table-cell>{money(r.lastTouchRevenue,d.currency)}</s-table-cell><s-table-cell>{money(r.linearRevenue,d.currency)}</s-table-cell><s-table-cell>{money(r.weightedRevenue,d.currency)}</s-table-cell><s-table-cell>{r.attributedOrders.toFixed(2)}</s-table-cell><s-table-cell>{r.weightedOrders.toFixed(2)}</s-table-cell></s-table-row>)}</s-table-body></s-table>}
      <s-button href="/app/pixel">Configure storefront tracking</s-button>
    </s-section>
    <s-section heading="Customer journey path analysis">
      <s-paragraph>See the most common observed campaign sequences before a Shopify order. Paths use consented, order-linked storefront events only; they do not identify anonymous visitors across devices or include journeys that could not be linked to an order.</s-paragraph>
      <s-grid gridTemplateColumns="repeat(2,minmax(0,1fr))" gap="base">
        <s-grid-item><s-section heading="Orders with linked journeys"><s-heading>{d.journeyOrderCount.toLocaleString()}</s-heading></s-section></s-grid-item>
        <s-grid-item><s-section heading="Average time from first observed touch"><s-heading>{d.averageJourneyDays.toFixed(1)} days</s-heading></s-section></s-grid-item>
      </s-grid>
      {d.journeyPaths.length===0 ? <s-paragraph>No linked customer paths are available yet. Install the storefront pixel and collect consented events.</s-paragraph> : <s-table><s-table-header-row><s-table-header>Observed campaign path</s-table-header><s-table-header>Orders</s-table-header><s-table-header>Revenue</s-table-header><s-table-header>Avg. days to order</s-table-header><s-table-header>Avg. events</s-table-header></s-table-header-row><s-table-body>{d.journeyPaths.map((p:any)=><s-table-row key={p.path}><s-table-cell>{p.path}</s-table-cell><s-table-cell>{p.orders}</s-table-cell><s-table-cell>{money(p.revenue,d.currency)}</s-table-cell><s-table-cell>{p.averageConversionDays.toFixed(1)}</s-table-cell><s-table-cell>{p.averageTouchpoints.toFixed(1)}</s-table-cell></s-table-row>)}</s-table-body></s-table>}
    </s-section>
    <s-section heading="Channel and campaign performance">
      {d.campaigns.length===0?<s-paragraph>No Shopify orders found in this period.</s-paragraph>:<s-table><s-table-header-row><s-table-header listSlot="primary">Channel / campaign</s-table-header><s-table-header>Orders</s-table-header><s-table-header>Customers</s-table-header><s-table-header>Revenue</s-table-header><s-table-header>Spend matched</s-table-header><s-table-header>Indicative ROAS</s-table-header></s-table-header-row><s-table-body>{d.campaigns.map((r)=><s-table-row key={r.key}><s-table-cell>{r.channel} · {r.campaign}</s-table-cell><s-table-cell>{r.orders}</s-table-cell><s-table-cell>{r.customers}</s-table-cell><s-table-cell>{money(r.revenue,d.currency)}</s-table-cell><s-table-cell>{r.spend?money(r.spend,d.currency):"—"}</s-table-cell><s-table-cell>{r.roas===null?"—":`${r.roas.toFixed(2)}x`}</s-table-cell></s-table-row>)}</s-table-body></s-table>}
    </s-section>
    <s-section slot="aside" heading="How to improve tracking"><s-paragraph>Use consistent UTM tags on every paid campaign: utm_source, utm_medium, utm_campaign. Keep the campaign name identical to the campaign field in Marketing Analytics. Spend is matched only when channel and campaign names align.</s-paragraph><s-paragraph>ROAS is shown only when matching spend exists. This report does not claim Meta, Google, or TikTok platform attribution and does not deduplicate cross-device journeys. Pixel-based models start only after the tracking extension is installed and consented events are received.</s-paragraph><s-button href="/app/marketing">Open Marketing Analytics</s-button></s-section>
  </s-page>;
}
export const headers: HeadersFunction = (args) => boundary.headers(args);
