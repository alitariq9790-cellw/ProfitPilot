import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import prisma from "../db.server";

const QUERY = `#graphql
query FulfillmentProfitabilityOrders($after: String, $query: String!) {
  orders(first: 100, after: $after, sortKey: CREATED_AT, reverse: true, query: $query) {
    edges { cursor node {
      id name createdAt
      currentTotalPriceSet { shopMoney { amount currencyCode } }
      totalRefundedSet { shopMoney { amount currencyCode } }
      lineItems(first: 100) { edges { node {
        id title sku quantity currentQuantity
        variant { inventoryItem { unitCost { amount currencyCode } } }
      } } }
    } }
    pageInfo { hasNextPage endCursor }
  }
  shop { currencyCode }
}`;

type OrderNode = {
  id: string; name: string; createdAt: string;
  currentTotalPriceSet: { shopMoney: { amount: string; currencyCode: string } };
  totalRefundedSet: { shopMoney: { amount: string; currencyCode: string } };
  lineItems: { edges: { node: { id: string; title: string; sku: string | null; quantity: number; currentQuantity: number; variant: { inventoryItem: { unitCost: { amount: string; currencyCode: string } | null } | null } | null } }[] };
};

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const url = new URL(request.url);
  const daysRaw = url.searchParams.get("range") || "30";
  const days = ["30", "90"].includes(daysRaw) ? Number(daysRaw) : 30;
  const since = new Date(Date.now() - days * 86400000);
  const query = `created_at:>=${since.toISOString()}`;
  const orders: OrderNode[] = [];
  let after: string | null = null;
  let hasNext = true;
  let capped = false;
  let currency = "USD";
  while (hasNext && orders.length < 5000) {
    const response = await admin.graphql(QUERY, { variables: { after, query } });
    const body = await response.json() as any;
    if (body.errors?.length) throw new Response("Shopify order data could not be loaded: " + body.errors.map((e: any) => e.message).join("; "), { status: 502 });
    currency = body.data?.shop?.currencyCode || currency;
    const connection = body.data?.orders;
    if (!connection) throw new Response("Shopify returned incomplete order data.", { status: 502 });
    orders.push(...connection.edges.map((edge: any) => edge.node));
    hasNext = Boolean(connection.pageInfo?.hasNextPage);
    after = connection.pageInfo?.endCursor || null;
    if (hasNext && !after) throw new Response("Shopify order pagination stopped unexpectedly.", { status: 502 });
  }
  capped = orders.length >= 5000 && hasNext;
  const orderIds = orders.map(order => order.id);
  const [costSnapshots, shipments, expenses] = await Promise.all([
    prisma.orderLineCostSnapshot.findMany({ where: { shop: session.shop, orderId: { in: orderIds } } }),
    prisma.shippingShipment.findMany({ where: { shop: session.shop, orderId: { in: orderIds } }, orderBy: { createdAt: "desc" } }),
    prisma.expense.findMany({ where: { shop: session.shop, category: "Shipping", orderId: { in: orderIds } } }),
  ]);
  const costsByLine = new Map(costSnapshots.map((row: any) => [row.orderLineItemId, row]));
  const shipmentsByOrder = new Map<string, any[]>();
  for (const shipment of shipments) {
    if (!shipment.orderId) continue;
    const list = shipmentsByOrder.get(shipment.orderId) || [];
    list.push(shipment); shipmentsByOrder.set(shipment.orderId, list);
  }
  const expensesByOrder = new Map<string, number>();
  for (const expense of expenses) {
    if (!expense.orderId || (expense.currencyCode && expense.currencyCode !== currency)) continue;
    expensesByOrder.set(expense.orderId, (expensesByOrder.get(expense.orderId) || 0) + Math.max(0, expense.amount));
  }
  const rows = orders.map(order => {
    const revenue = Number(order.currentTotalPriceSet?.shopMoney?.amount || 0);
    const refunded = Number(order.totalRefundedSet?.shopMoney?.amount || 0);
    let cogs = 0, costedUnits = 0, totalUnits = 0;
    for (const edge of order.lineItems.edges) {
      const line = edge.node;
      const qty = Math.max(0, Number(line.currentQuantity ?? line.quantity ?? 0));
      totalUnits += qty;
      const snapshot: any = costsByLine.get(line.id);
      const unitCost = snapshot?.unitCost != null && (!snapshot.currencyCode || snapshot.currencyCode === currency)
        ? Number(snapshot.unitCost)
        : line.variant?.inventoryItem?.unitCost?.currencyCode === currency
          ? Number(line.variant.inventoryItem.unitCost.amount)
          : null;
      if (unitCost != null && Number.isFinite(unitCost) && unitCost >= 0) { cogs += unitCost * qty; costedUnits += qty; }
    }
    const orderShipments = shipmentsByOrder.get(order.id) || [];
    const shipmentCost = orderShipments.filter(s => ["purchased", "fulfilled"].includes(s.status) && s.refundStatus !== "refunded" && s.currency === currency && s.amount != null)
      .reduce((sum, s) => sum + Math.max(0, Number(s.amount)), 0);
    const expenseCost = expensesByOrder.get(order.id) || 0;
    // A shipping expense may be the accounting copy of a purchased label.
    // Use the higher known total rather than adding both and double-counting it.
    const carrierCost = Math.max(shipmentCost, expenseCost);
    const revenueNetOfRefunds = Math.max(0, revenue - (Number.isFinite(refunded) ? refunded : 0));
    const knownContribution = revenueNetOfRefunds - cogs - carrierCost;
    return {
      id: order.id, name: order.name, createdAt: order.createdAt, revenue, refunded,
      cogs, costedUnits, totalUnits, costCoverage: totalUnits ? costedUnits / totalUnits * 100 : 0,
      shipmentCost, expenseCost, carrierCost, knownContribution,
      carrierSource: shipmentCost && expenseCost ? "Higher of label and linked expense totals (deduplicated)" : shipmentCost ? "Shipping label records" : expenseCost ? "Linked shipping expenses" : "No linked carrier cost",
      currency: order.currentTotalPriceSet?.shopMoney?.currencyCode || currency,
    };
  }).filter(row => row.currency === currency).sort((a, b) => b.knownContribution - a.knownContribution);
  const totalRevenue = rows.reduce((n, r) => n + r.revenue, 0);
  const totalRefunds = rows.reduce((n, r) => n + r.refunded, 0);
  const totalCogs = rows.reduce((n, r) => n + r.cogs, 0);
  const totalCarrierCost = rows.reduce((n, r) => n + r.carrierCost, 0);
  const totalCostedUnits = rows.reduce((n, r) => n + r.costedUnits, 0);
  const totalUnits = rows.reduce((n, r) => n + r.totalUnits, 0);
  return { days, currency, rows, capped, scanned: orders.length, totalRevenue, totalRefunds, totalCogs, totalCarrierCost, knownContribution: totalRevenue - totalRefunds - totalCogs - totalCarrierCost, costCoverage: totalUnits ? totalCostedUnits / totalUnits * 100 : 0, ordersWithCarrierCost: rows.filter(r => r.carrierCost > 0).length };
};

const money = (value: number, currency: string) => new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: 2 }).format(value);

export default function FulfillmentProfitability() {
  const d = useLoaderData<typeof loader>();
  return <s-page heading="Fulfillment profitability">
    <s-section>
      <s-paragraph>Order-level contribution after refunds, captured product costs and known carrier costs. Carrier label records and linked shipping expenses are deduplicated conservatively by using the higher amount, not adding both. This is not full net profit: payment fees, taxes, duties, overhead and unlinked carrier surcharges may be missing.</s-paragraph>
      <s-stack direction="inline" gap="base">
        <s-button href="/app/fulfillment-profitability?range=30" variant={d.days === 30 ? "primary" : "secondary"}>30 days</s-button>
        <s-button href="/app/fulfillment-profitability?range=90" variant={d.days === 90 ? "primary" : "secondary"}>90 days</s-button>
      </s-stack>
    </s-section>
    {d.capped && <s-section><s-banner tone="warning">The report reached the 5,000-order safety limit; totals may be incomplete.</s-banner></s-section>}
    <s-grid gridTemplateColumns="repeat(2,minmax(0,1fr))" gap="base">
      <s-grid-item><s-section heading="Net revenue after refunds"><s-heading>{money(d.totalRevenue-d.totalRefunds,d.currency)}</s-heading></s-section></s-grid-item>
      <s-grid-item><s-section heading="Known contribution"><s-heading>{money(d.knownContribution,d.currency)}</s-heading></s-section></s-grid-item>
      <s-grid-item><s-section heading="Captured product costs"><s-heading>{money(d.totalCogs,d.currency)}</s-heading><s-text>{d.costCoverage.toFixed(1)}% unit cost coverage</s-text></s-section></s-grid-item>
      <s-grid-item><s-section heading="Known carrier costs"><s-heading>{money(d.totalCarrierCost,d.currency)}</s-heading><s-text>{d.ordersWithCarrierCost} orders with linked carrier cost</s-text></s-section></s-grid-item>
    </s-grid>
    <s-section heading="Order contribution detail">
      <s-text>{d.scanned} orders scanned · sorted by known contribution</s-text>
      {d.rows.length ? <s-table>
        <s-table-header-row><s-table-header>Order</s-table-header><s-table-header>Revenue</s-table-header><s-table-header>Refunds</s-table-header><s-table-header>Product cost</s-table-header><s-table-header>Carrier cost</s-table-header><s-table-header>Known contribution</s-table-header><s-table-header>Cost coverage</s-table-header></s-table-header-row>
        <s-table-body>{d.rows.slice(0,200).map(row => <s-table-row key={row.id}>
          <s-table-cell><s-link href={`https://admin.shopify.com/store/${new URL("https://" + row.id.split("/")[2]).hostname.split(".")[0]}/orders/${row.id.split("/").pop()}`}>{row.name}</s-link><s-text>{new Date(row.createdAt).toLocaleDateString()}</s-text></s-table-cell>
          <s-table-cell>{money(row.revenue,row.currency)}</s-table-cell><s-table-cell>{money(row.refunded,row.currency)}</s-table-cell><s-table-cell>{money(row.cogs,row.currency)}</s-table-cell><s-table-cell>{money(row.carrierCost,row.currency)}<s-text>{row.carrierSource}</s-text></s-table-cell><s-table-cell>{money(row.knownContribution,row.currency)}</s-table-cell><s-table-cell>{row.costCoverage.toFixed(0)}%</s-table-cell>
        </s-table-row>)}</s-table-body>
      </s-table> : <s-banner tone="info">No Shopify orders found in this reporting window.</s-banner>}
    </s-section>
  </s-page>;
}
export const headers: HeadersFunction = (args) => boundary.headers(args);
