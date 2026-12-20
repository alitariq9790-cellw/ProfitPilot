import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";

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
  const { admin } = await authenticate.admin(request);
  const since = new Date();
  since.setDate(since.getDate() - 30);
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

  const unitsByVariant = new Map<string, number>();\n  const units7dByVariant = new Map<string, number>();\n  const sevenDaysAgo = Date.now() - 7 * 86400000;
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
        unitsByVariant.set(variantId, (unitsByVariant.get(variantId) ?? 0) + units);\n        if (new Date(order.createdAt).getTime() >= sevenDaysAgo) units7dByVariant.set(variantId, (units7dByVariant.get(variantId) ?? 0) + units);
      }
    }
    orderHasNext = Boolean(connection?.pageInfo?.hasNextPage) && scannedOrders < 5000;
    orderAfter = connection?.pageInfo?.endCursor ?? null;
    if (!orderAfter && orderHasNext) throw new Error("Shopify order pagination stopped unexpectedly.");
  }

  const rows = variants
    .filter((variant) => variant.inventoryItem?.tracked)
    .map((variant) => {
      const available = Number(variant.inventoryQuantity ?? 0);
      const unitsSold = unitsByVariant.get(variant.id) ?? 0;
      const unitsSold7d = units7dByVariant.get(variant.id) ?? 0;
      const dailyVelocity30d = unitsSold / 30;
      const dailyVelocity7d = unitsSold7d / 7;
      // Weighted statistical forecast: 60% recent pace and 40% monthly pace.
      const forecastDailyDemand = dailyVelocity7d * 0.6 + dailyVelocity30d * 0.4;
      const daysRemaining = forecastDailyDemand > 0 ? available / forecastDailyDemand : null;
      const demandTrend = dailyVelocity30d > 0 ? (dailyVelocity7d / dailyVelocity30d - 1) * 100 : null;
      const suggestedReorder = forecastDailyDemand > 0 ? Math.max(0, Math.ceil(forecastDailyDemand * 37 - available)) : null;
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
        unitsSold,
        unitsSold7d,
        dailyVelocity30d,
        dailyVelocity7d,
        forecastDailyDemand,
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

  return {
    rows,
    currency,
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
          Inventory quantities and product costs come from Shopify. Demand forecast blends the last 7 days (60% weight) and 30 days (40% weight) of non-cancelled Shopify order line items. Suggested reorder quantity targets 30 days of forecast demand plus a 7-day buffer. This is a transparent statistical forecast, not an AI/seasonality model. It does not yet account for supplier lead times or open purchase orders.
        </s-banner>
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
              <s-table-header>Sold · 7 days</s-table-header>\n              <s-table-header>Sold · 7 days</s-table-header>
              <s-table-header>Sold · 30 days</s-table-header>
              <s-table-header>Demand trend</s-table-header>\n              <s-table-header>Demand trend</s-table-header>
              <s-table-header>Estimated days left</s-table-header>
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
                  <s-table-cell>{row.unitsSold7d.toLocaleString()}</s-table-cell>\n                  <s-table-cell>{row.unitsSold7d.toLocaleString()}</s-table-cell>
                  <s-table-cell>{row.unitsSold.toLocaleString()}</s-table-cell>
                  <s-table-cell>{row.demandTrend == null ? "—" : `${row.demandTrend >= 0 ? "+" : ""}${row.demandTrend.toFixed(0)}%`}</s-table-cell>\n                  <s-table-cell>{row.demandTrend == null ? "—" : `${row.demandTrend >= 0 ? "+" : ""}${row.demandTrend.toFixed(0)}%`}</s-table-cell>
                  <s-table-cell>{row.daysRemaining == null ? "No recent sales" : `${row.daysRemaining.toFixed(1)} days`}</s-table-cell>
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
        <s-paragraph>Forecast daily demand = 60% of the last-7-day daily rate + 40% of the last-30-day daily rate. Estimated days remaining uses that blended rate. Suggested reorder = units needed to reach 37 days of forecast demand (30-day target plus 7-day buffer), rounded up. No recent demand means no reorder quantity is suggested. Stock cost value excludes variants without a recorded unit cost.</s-paragraph>
        {data.inventoryCapped && <s-banner tone="warning">The inventory scan reached its 2,000-variant safety limit. This view may not include every product.</s-banner>}
        {data.ordersCapped && <s-banner tone="warning">The demand scan reached its 5,000-order safety limit. Sales velocity may be understated.</s-banner>}
        <s-paragraph>Scanned {data.scannedVariants.toLocaleString()} variants and {data.scannedOrders.toLocaleString()} orders. No inventory or purchase-order changes are made by this page.</s-paragraph>
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (args) => boundary.headers(args);
