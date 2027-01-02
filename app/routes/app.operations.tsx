import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import prisma from "../db.server";
import { reconcileCashFlow } from "../lib/operations-intelligence.server";

type SettlementRow = { channel: string; externalRef: string; expectedAmount: number; receivedAmount: number; currency: string; settlementDate: Date; status: string };
type SupplierRow = { id: string; name: string; email: string | null };
type PurchaseOrderRow = { id: string; supplierId: string; reference: string; status: string; currency: string; subtotal: number; freight: number; duties: number; otherCosts: number; orderedAt: Date; expectedAt: Date | null; supplier: { name: string } };
type ExpenseRow = { category: string; amount: number };

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;
  const [settlements, suppliers, purchaseOrders, expenses] = await Promise.all([
    prisma.settlementRecord.findMany({
      where: { shop },
      orderBy: { settlementDate: "desc" },
      take: 200,
    }),
    prisma.supplier.findMany({
      where: { shop },
      orderBy: { updatedAt: "desc" },
      take: 100,
    }),
    prisma.purchaseOrder.findMany({
      where: { shop },
      include: { supplier: { select: { name: true } } },
      orderBy: { orderedAt: "desc" },
      take: 100,
    }),
    prisma.expense.findMany({
      where: { shop, incurredAt: { gte: new Date(Date.now() - 90 * 86400000) } },
      orderBy: { incurredAt: "desc" },
      take: 500,
    }),
  ]) as [SettlementRow[], SupplierRow[], PurchaseOrderRow[], ExpenseRow[]];

  const reconciliation = reconcileCashFlow(settlements.map((row) => ({
    channel: row.channel,
    reference: row.externalRef,
    expected: row.expectedAmount,
    received: row.receivedAmount,
    currency: row.currency,
    settlementDate: row.settlementDate.toISOString(),
    status: row.status,
  })));
  const leadTimes = purchaseOrders
    .filter((order) => order.expectedAt && order.expectedAt >= order.orderedAt)
    .map((order) => ({
      supplier: order.supplier.name,
      days: Math.ceil((order.expectedAt!.getTime() - order.orderedAt.getTime()) / 86400000),
    }));
  const supplierPerformance = suppliers.map((supplier) => {
    const values = leadTimes.filter((row) => row.supplier === supplier.name).map((row) => row.days);
    return {
      id: supplier.id,
      name: supplier.name,
      email: supplier.email,
      purchaseOrders: purchaseOrders.filter((order) => order.supplierId === supplier.id).length,
      averageLeadTimeDays: values.length ? Number((values.reduce((a, b) => a + b, 0) / values.length).toFixed(1)) : null,
    };
  });
  const expensesByCategory = new Map<string, number>();
  for (const expense of expenses) {
    expensesByCategory.set(expense.category, (expensesByCategory.get(expense.category) ?? 0) + expense.amount);
  }
  return {
    reconciliation,
    supplierPerformance,
    purchaseOrders: purchaseOrders.map((order) => ({
      id: order.id,
      reference: order.reference,
      supplier: order.supplier.name,
      status: order.status,
      currency: order.currency,
      total: order.subtotal + order.freight + order.duties + order.otherCosts,
      orderedAt: order.orderedAt.toISOString(),
      expectedAt: order.expectedAt?.toISOString() ?? null,
    })),
    expensesByCategory: [...expensesByCategory.entries()]
      .map(([category, amount]) => ({ category, amount: Number(amount.toFixed(2)) }))
      .sort((a, b) => b.amount - a.amount),
    expenseCount: expenses.length,
    settlementCount: settlements.length,
  };
};

const money = (amount: number, currency: string) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: 2 }).format(amount);

export default function Operations() {
  const data = useLoaderData<typeof loader>();
  return (
    <s-page heading="Operations intelligence">
      <s-section heading="Cash-flow reconciliation">
        <s-paragraph>Match recorded Shopify and payment-channel settlements against expected payouts. Differences are flagged for review; amounts remain separated by currency.</s-paragraph>
        <s-grid gridTemplateColumns="repeat(auto-fit, minmax(150px, 1fr))" gap="base">
          {data.reconciliation.totalsByCurrency.map((total) => (
            <s-box key={total.currency} border="base" borderRadius="base" padding="base">
              <s-text type="strong">{total.currency}</s-text>
              <s-heading>{money(total.received, total.currency)}</s-heading>
              <s-text color="subdued">Variance: {money(total.variance, total.currency)}</s-text>
              <s-text color="subdued">Expected: {money(total.expected, total.currency)}</s-text>
            </s-box>
          ))}
        </s-grid>
        <s-paragraph>{data.reconciliation.matchedCount} matched · {data.reconciliation.reviewCount} requiring review · {data.settlementCount} recorded settlements</s-paragraph>
        {data.reconciliation.items.length === 0 ? <s-banner tone="info">No settlement records yet. Add payout records to begin reconciliation.</s-banner> : (
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="primary">Reference</s-table-header>
              <s-table-header>Channel</s-table-header>
              <s-table-header>Expected</s-table-header>
              <s-table-header>Received</s-table-header>
              <s-table-header>Variance</s-table-header>
              <s-table-header>Status</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {data.reconciliation.items.map((row) => (
                <s-table-row key={row.channel + row.reference}>
                  <s-table-cell>{row.reference}</s-table-cell>
                  <s-table-cell>{row.channel}</s-table-cell>
                  <s-table-cell>{money(row.expected, row.currency)}</s-table-cell>
                  <s-table-cell>{money(row.received, row.currency)}</s-table-cell>
                  <s-table-cell>{money(row.variance, row.currency)}</s-table-cell>
                  <s-table-cell>{row.matchStatus === "matched" ? "Matched" : row.matchStatus === "unpaid" ? "Unpaid" : "Review"}</s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        )}
      </s-section>
      <s-section heading="Supplier reliability">
        <s-paragraph>Lead-time estimates are calculated from expected delivery dates recorded on purchase orders. They are estimates, not confirmed delivery scans.</s-paragraph>
        {data.supplierPerformance.length === 0 ? <s-banner tone="info">Add suppliers and purchase orders to build supplier performance history.</s-banner> : (
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="primary">Supplier</s-table-header>
              <s-table-header>Purchase orders</s-table-header>
              <s-table-header>Average planned lead time</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {data.supplierPerformance.map((supplier) => (
                <s-table-row key={supplier.id}>
                  <s-table-cell>{supplier.name}</s-table-cell>
                  <s-table-cell>{supplier.purchaseOrders}</s-table-cell>
                  <s-table-cell>{supplier.averageLeadTimeDays === null ? "Insufficient history" : `${supplier.averageLeadTimeDays} days`}</s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        )}
      </s-section>
      <s-section heading="Recent purchase orders">
        {data.purchaseOrders.length === 0 ? <s-paragraph>No purchase orders recorded.</s-paragraph> : (
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="primary">Reference</s-table-header>
              <s-table-header>Supplier</s-table-header>
              <s-table-header>Status</s-table-header>
              <s-table-header>Total</s-table-header>
              <s-table-header>Expected</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {data.purchaseOrders.map((order) => (
                <s-table-row key={order.id}>
                  <s-table-cell>{order.reference}</s-table-cell>
                  <s-table-cell>{order.supplier}</s-table-cell>
                  <s-table-cell>{order.status}</s-table-cell>
                  <s-table-cell>{money(order.total, order.currency)}</s-table-cell>
                  <s-table-cell>{order.expectedAt ? new Date(order.expectedAt).toLocaleDateString() : "Not set"}</s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        )}
      </s-section>
      <s-section heading="Operating expenses (last 90 days)">
        <s-paragraph>{data.expenseCount} recorded expense entries.</s-paragraph>
        {data.expensesByCategory.length === 0 ? <s-paragraph>No expenses recorded for this period.</s-paragraph> : (
          <s-table>
            <s-table-header-row><s-table-header listSlot="primary">Category</s-table-header><s-table-header>Total</s-table-header></s-table-header-row>
            <s-table-body>{data.expensesByCategory.map((item) => <s-table-row key={item.category}><s-table-cell>{item.category}</s-table-cell><s-table-cell>{item.amount.toFixed(2)}</s-table-cell></s-table-row>)}</s-table-body>
          </s-table>
        )}
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (args) => boundary.headers(args);
