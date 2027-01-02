import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate, unauthenticated } from "../shopify.server";
import prisma from "../db.server";
import { getProfitSnapshot } from "../lib/profit.server";
import { aggregateMerchantStores } from "../lib/multi-store-analytics.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const url = new URL(request.url);
  const requestedRange = url.searchParams.get("range");
  const range = (["7", "30", "90", "365"].includes(requestedRange ?? "") ? requestedRange : "30") as "7" | "30" | "90" | "365";
  const membership = await prisma.merchantStore.findUnique({
    where: { shop: session.shop },
    include: { account: { include: { stores: { where: { status: "active" }, orderBy: { linkedAt: "asc" } } } } },
  });
  if (!membership) return { accountName: null, rangeDays: Number(range), summaries: [], stores: [], failures: [], totalStores: 0 };

  const memberships = membership.account.stores.map((store) => ({
    accountId: membership.accountId, shop: store.shop, status: store.status,
  }));
  const activeStores = membership.account.stores.slice(0, 10);
  const results = await Promise.all(activeStores.map(async (store) => {
    try {
      const { admin } = await unauthenticated.admin(store.shop);
      const snapshot = await getProfitSnapshot(admin, store.shop, range);
      return {
        ok: true as const,
        metric: {
          shop: store.shop,
          currency: String(snapshot.currency ?? store.currency ?? "").toUpperCase(),
          revenue: Number(snapshot.revenue ?? 0),
          profit: Number(snapshot.estimatedProfit ?? 0),
          orders: Number(snapshot.orderCount ?? 0),
          adSpend: Number(snapshot.adSpend ?? 0),
        },
        displayName: store.displayName ?? store.shop,
      };
    } catch {
      return { ok: false as const, shop: store.shop };
    }
  }));
  const metrics = results.filter((item): item is Extract<typeof item, {ok: true}> => item.ok);
  const summaries = aggregateMerchantStores(
    membership.accountId,
    memberships,
    metrics.map((item) => item.metric),
  );
  return {
    accountName: membership.account.name,
    rangeDays: Number(range),
    summaries,
    stores: metrics.map((item) => ({ ...item.metric, displayName: item.displayName })),
    failures: results.filter((item): item is Extract<typeof item, {ok: false}> => !item.ok).map((item) => item.shop),
    totalStores: membership.account.stores.length,
  };
};

function money(value: number, currency: string) {
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: 2 }).format(value);
  } catch {
    return `${currency} ${value.toFixed(2)}`;
  }
}

export default function MultiStoreDashboard() {
  const data = useLoaderData<typeof loader>();
  return (
    <s-page heading="Consolidated store analytics">
      <s-section>
        <s-paragraph>{data.accountName ? `Merchant account: ${data.accountName}` : "This store is not linked to a merchant account yet."} · Last {data.rangeDays} days</s-paragraph>
        <s-stack direction="inline" gap="small">
          <s-button href="/app/stores">Manage linked stores</s-button>
          {[7, 30, 90, 365].map((days) => <s-button key={days} href={`/app/multi-store?range=${days}`} variant={data.rangeDays === days ? "primary" : "secondary"}>{days === 365 ? "12 months" : `${days} days`}</s-button>)}
        </s-stack>
      </s-section>
      {!data.accountName ? <s-section><s-banner tone="info">Create a merchant account and link another Shopify store from Multi-store accounts to enable consolidated reporting.</s-banner></s-section> : <>
        {data.totalStores > 10 && <s-section><s-banner tone="warning">This dashboard currently loads up to 10 linked stores per request. {data.totalStores - 10} additional store(s) are not included yet.</s-banner></s-section>}
        {data.failures.length > 0 && <s-section><s-banner tone="warning" heading="Some stores could not be synced">{data.failures.join(", ")}. Check that ProfitPilot is still installed and authorized on each store. Available stores are shown below; failed stores are excluded rather than treated as zero.</s-banner></s-section>}
        {data.summaries.length === 0 ? <s-section><s-banner tone="warning">No store metrics could be loaded. Reauthorize linked stores and retry.</s-banner></s-section> : data.summaries.map((summary) => (
          <s-section key={summary.currency} heading={`Combined totals · ${summary.currency}`}>
            <s-grid gridTemplateColumns="repeat(2, minmax(0, 1fr))" gap="base">
              <s-grid-item><s-box border="base" borderRadius="base" padding="base"><s-text color="subdued">Revenue</s-text><s-heading>{money(summary.revenue, summary.currency)}</s-heading></s-box></s-grid-item>
              <s-grid-item><s-box border="base" borderRadius="base" padding="base"><s-text color="subdued">Estimated profit</s-text><s-heading>{money(summary.profit, summary.currency)}</s-heading></s-box></s-grid-item>
              <s-grid-item><s-box border="base" borderRadius="base" padding="base"><s-text color="subdued">Orders</s-text><s-heading>{summary.orders.toLocaleString()}</s-heading></s-box></s-grid-item>
              <s-grid-item><s-box border="base" borderRadius="base" padding="base"><s-text color="subdued">Advertising spend</s-text><s-heading>{money(summary.adSpend, summary.currency)}</s-heading></s-box></s-grid-item>
            </s-grid>
            <s-text color="subdued">{summary.storeCount} store(s) in this currency group. Different currencies are never added together.</s-text>
          </s-section>
        ))}
        <s-section heading="Store-by-store performance">
          <s-table>
            <s-table-header-row><s-table-header listSlot="primary">Store</s-table-header><s-table-header>Currency</s-table-header><s-table-header>Revenue</s-table-header><s-table-header>Estimated profit</s-table-header><s-table-header>Orders</s-table-header><s-table-header>Ad spend</s-table-header></s-table-header-row>
            <s-table-body>{data.stores.map((store) => <s-table-row key={store.shop}>
              <s-table-cell><s-stack direction="block" gap="none"><s-text>{store.displayName}</s-text><s-text color="subdued">{store.shop}</s-text></s-stack></s-table-cell>
              <s-table-cell>{store.currency || "Unknown"}</s-table-cell>
              <s-table-cell>{store.currency ? money(store.revenue, store.currency) : "—"}</s-table-cell>
              <s-table-cell>{store.currency ? money(store.profit, store.currency) : "—"}</s-table-cell>
              <s-table-cell>{store.orders.toLocaleString()}</s-table-cell>
              <s-table-cell>{store.currency ? money(store.adSpend, store.currency) : "—"}</s-table-cell>
            </s-table-row>)}</s-table-body>
          </s-table>
        </s-section>
        <s-section><s-banner tone="info" heading="How to interpret these totals">Each store is queried using its own saved Shopify authorization and only active stores explicitly linked to this merchant account are included. Revenue and profit follow each store's ProfitPilot snapshot definitions. Currency groups are kept separate; no foreign-exchange conversion is applied. Failed stores are excluded and identified above.</s-banner></s-section>
      </>}
    </s-page>
  );
}

export const headers: HeadersFunction = (args) => boundary.headers(args);
