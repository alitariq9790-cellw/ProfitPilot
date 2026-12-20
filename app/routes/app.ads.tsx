import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Form, useActionData, useLoaderData } from "react-router";
import { authenticate } from "../shopify.server.js";
import prisma from "../db.server.js";
import { syncProvider } from "../lib/ad-platforms.server.js";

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
  let orderAfter: string | null = null, hasMoreOrders = true;
  while (hasMoreOrders && shopifyTotalOrders < 500) {
    const response = await admin.graphql(`#graphql
      query MetaShopifyReconciliation($after: String, $query: String!) {
        orders(first: 100, after: $after, sortKey: CREATED_AT, reverse: true, query: $query) {
          edges { cursor node { createdAt sourceName landingPageUrl referringSite currentTotalPriceSet { shopMoney { amount currencyCode } } } }
          pageInfo { hasNextPage endCursor }
        }
        shop { currencyCode }
      }`, { variables: { after: orderAfter, query: `created_at:>=${since.toISOString()}` } });
    const body = await response.json();
    if (body.errors?.length) throw new Error(body.errors.map((e: any) => e.message).join("; "));
    shopCurrency = body.data?.shop?.currencyCode || shopCurrency;
    const connection = body.data?.orders;
    for (const edge of connection?.edges || []) {
      const order = edge.node;
      const amount = Number(order.currentTotalPriceSet?.shopMoney?.amount || 0);
      const currency = order.currentTotalPriceSet?.shopMoney?.currencyCode || shopCurrency;
      if (currency === shopCurrency && Number.isFinite(amount)) shopifyTotalRevenue += amount;
      shopifyTotalOrders++;
      let source = String(order.sourceName || "").toLowerCase();
      let referrer = String(order.referringSite || "").toLowerCase();
      try { referrer = referrer ? new URL(referrer).hostname.toLowerCase() : ""; } catch {}
      let utm = "";
      try { utm = new URL(order.landingPageUrl || "https://invalid.local").searchParams.get("utm_source")?.toLowerCase() || ""; } catch {}
      const isMeta = ["facebook", "instagram", "meta", "fb", "ig"].some((v) => source.includes(v) || utm.includes(v) || referrer.includes(v));
      if (isMeta) { shopifyMetaOrders++; if (currency === shopCurrency && Number.isFinite(amount)) shopifyMetaRevenue += amount; }
    }
    hasMoreOrders = Boolean(connection?.pageInfo?.hasNextPage);
    orderAfter = connection?.pageInfo?.endCursor || null;
    if (!orderAfter && hasMoreOrders) throw new Error("Shopify order pagination stopped unexpectedly.");
  }
  return { connections, spend, metaAds, metaAttribution, days, attributionWindow, metaConnected: url.searchParams.get("metaConnected") === "1", shopifyTotalOrders, shopifyTotalRevenue, shopifyMetaOrders, shopifyMetaRevenue, shopCurrency, reconciliationCapped: shopifyTotalOrders >= 500 && hasMoreOrders };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const form = await request.formData();
  const intent = String(form.get("intent") || "");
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
    return { ok: errors.length === 0, message: `Updated ${rows} campaign/ad daily records.${errors.length ? " " + errors.join(" · ") : ""}` };
  }
  return { ok: false, message: "Unknown action." };
};

function money(value: number, currency: string) {
  try { return new Intl.NumberFormat(undefined, { style: "currency", currency, maximumFractionDigits: 2 }).format(value); }
  catch { return value.toFixed(2) + " " + currency; }
}
export default function AdsConnections() {
  const { connections, spend, metaAds, days, metaConnected } = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const metaConnections = connections.filter((item) => item.provider === "meta");
  const totalsByCurrency = new Map<string, { spend: number; purchases: number; value: number }>();
  for (const row of metaAds) {
    const total = totalsByCurrency.get(row.currency) || { spend: 0, purchases: 0, value: 0 };
    total.spend += row.spend; total.purchases += row.purchases; total.value += row.purchaseValue;
    totalsByCurrency.set(row.currency, total);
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
      map.set(groupedKey, item);
    }
  }
  const renderRows = (map: Map<string, any>) => [...map.values()].sort((a, b) => b.spend - a.spend).slice(0, 100).map((row) =>
    <s-table-row key={row.id}><s-table-cell>{row.name}</s-table-cell><s-table-cell>{money(row.spend, row.currency)}</s-table-cell>
      <s-table-cell>{row.impressions.toLocaleString()}</s-table-cell><s-table-cell>{row.clicks.toLocaleString()}</s-table-cell>
      <s-table-cell>{row.purchases.toFixed(0)}</s-table-cell><s-table-cell>{money(row.purchaseValue, row.currency)}</s-table-cell>
      <s-table-cell>{row.spend > 0 ? (row.purchaseValue / row.spend).toFixed(2) + "x" : "—"}</s-table-cell>
      <s-table-cell>{row.impressions > 0 ? (row.clicks / row.impressions * 100).toFixed(2) + "%" : "—"}</s-table-cell>
      <s-table-cell>{row.clicks > 0 ? money(row.spend / row.clicks, row.currency) : "—"}</s-table-cell>
    </s-table-row>);
  const table = (map: Map<string, any>) => <s-table><s-table-header-row><s-table-header>Name</s-table-header><s-table-header>Spend</s-table-header><s-table-header>Impressions</s-table-header><s-table-header>Clicks</s-table-header><s-table-header>Purchases</s-table-header><s-table-header>Purchase value</s-table-header><s-table-header>ROAS</s-table-header><s-table-header>CTR</s-table-header><s-table-header>CPC</s-table-header></s-table-header-row>{renderRows(map)}</s-table>;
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
          <s-stack direction="inline" align="center" justify="space-between">
            <s-stack direction="block" gap="none"><s-text emphasis="bold">{connection.accountName || connection.externalAccountId}</s-text><s-text>{connection.externalAccountId}</s-text><s-text>Last sync: {connection.lastSyncedAt ? new Date(connection.lastSyncedAt).toLocaleString() : "Never"}</s-text></s-stack>
            <Form method="post"><input type="hidden" name="intent" value="sync"/><input type="hidden" name="id" value={connection.id}/><s-button submit>Sync this account</s-button></Form>
          </s-stack>
          {connection.lastError && <s-banner tone="critical">{connection.lastError}</s-banner>}
        </s-box>)}
      {metaConnections.length > 1 && <Form method="post"><input type="hidden" name="intent" value="sync"/><s-button variant="primary" submit>Sync all Meta accounts</s-button></Form>}
    </s-section>
    <s-section heading="Other advertising platforms">
      {connections.filter((connection) => connection.provider !== "meta").length === 0 ?
        <s-paragraph>Google Ads and other supported advertising networks can be connected separately when their developer credentials are configured.</s-paragraph> :
        connections.filter((connection) => connection.provider !== "meta").map((connection) => <s-section key={connection.id} heading={`${connection.provider.toUpperCase()} · ${connection.accountName || connection.externalAccountId || "Account"}`}>
          <s-text>Last sync: {connection.lastSyncedAt ? new Date(connection.lastSyncedAt).toLocaleString() : "Never"}</s-text>
          {connection.lastError && <s-banner tone="critical">{connection.lastError}</s-banner>}
          <Form method="post"><input type="hidden" name="intent" value="sync"/><input type="hidden" name="id" value={connection.id}/><s-button submit>Sync this account</s-button></Form>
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
      {metaAds.length === 0 ? <s-banner tone="info">No Meta insights have been synced for this period yet.</s-banner> : <></>}
    </s-section>
    <s-section heading="Campaign performance">{table(byCampaign)}</s-section>
    <s-section heading="Ad set performance">{table(byAdSet)}</s-section>
    <s-section heading="Individual ad performance">{table(byAd)}</s-section>
  </s-page>;
}
