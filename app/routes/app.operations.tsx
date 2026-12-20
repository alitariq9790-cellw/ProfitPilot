import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Form, useActionData, useLoaderData } from "react-router";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import prisma from "../db.server";

function parseCsv(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = []; let cell = ""; let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"' && quoted && text[i + 1] === '"') { cell += '"'; i++; }
    else if (ch === '"') quoted = !quoted;
    else if (ch === "," && !quoted) { row.push(cell.trim()); cell = ""; }
    else if ((ch === "\n" || ch === "\r") && !quoted) { if (ch === "\r" && text[i + 1] === "\n") i++; row.push(cell.trim()); cell = ""; if (row.some(Boolean)) rows.push(row); row = []; }
    else cell += ch;
  }
  row.push(cell.trim()); if (row.some(Boolean)) rows.push(row);
  return rows;
}
const clean = (value: FormDataEntryValue | null, max = 180) => String(value ?? "").trim().slice(0, max);
const money = (value: number, currency: string) => new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: 2 }).format(value);
const dateOrNull = (value: string) => value ? new Date(value + "T12:00:00") : null;

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const [supplierCount, suppliers, purchaseOrders, settlements, shopResponse] = await Promise.all([
    prisma.supplier.count({ where: { shop: session.shop } }),
    prisma.supplier.findMany({ where: { shop: session.shop }, orderBy: { name: "asc" }, take: 200 }),
    prisma.purchaseOrder.findMany({ where: { shop: session.shop }, include: { supplier: { select: { name: true } } }, orderBy: { orderedAt: "desc" }, take: 100 }),
    prisma.settlementRecord.findMany({ where: { shop: session.shop }, orderBy: { settlementDate: "desc" }, take: 100 }),
    admin.graphql("#graphql query OperationsShopCurrency { shop { currencyCode } }").then((r: Response) => r.json()).catch(() => null),
  ]);
  const currency = shopResponse?.data?.shop?.currencyCode ?? "USD";
  const openPOs = purchaseOrders.filter((po) => !["received", "cancelled"].includes(po.status));
  const outstandingPOValue = openPOs.reduce((sum, po) => sum + po.subtotal + po.freight + po.duties + po.otherCosts, 0);
  const unmatched = settlements.filter((s) => s.status !== "matched");
  const sameCurrencySettlements = settlements.filter((s) => s.currency === currency);
  const payoutExpected = sameCurrencySettlements.reduce((sum, s) => sum + s.expectedAmount, 0);
  const payoutReceived = sameCurrencySettlements.reduce((sum, s) => sum + s.receivedAmount, 0);
  const payoutVariance = payoutReceived - payoutExpected;
  const next30 = new Date(Date.now() + 30 * 86400000);
  const upcomingPOs = openPOs.filter((po) => po.expectedAt && po.expectedAt >= new Date() && po.expectedAt <= next30 && po.currency === currency);
  const upcomingCommitments = upcomingPOs.reduce((sum, po) => sum + po.subtotal + po.freight + po.duties + po.otherCosts, 0);
  return { suppliers, supplierCount, purchaseOrders, settlements, openPOs: openPOs.length, outstandingPOValue, unmatched, payoutVariance, payoutExpected, payoutReceived, upcomingPOs: upcomingPOs.length, upcomingCommitments, currency };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;
  const form = await request.formData();
  const intent = clean(form.get("intent"), 40);
  try {
    if (intent === "supplier") {
      const name = clean(form.get("name"), 120);
      const email = clean(form.get("email"), 180);
      const currency = clean(form.get("currency"), 3).toUpperCase() || "USD";
      const notes = clean(form.get("notes"), 1000);
      if (!name) throw new Error("Supplier name is required.");
      await prisma.supplier.upsert({
        where: { shop_name: { shop, name } },
        create: { shop, name, email: email || null, currency, notes: notes || null },
        update: { email: email || null, currency, notes: notes || null },
      });
      return { ok: true, message: "Supplier saved." };
    }
    if (intent === "purchase-order") {
      const supplierId = clean(form.get("supplierId"), 80);
      const reference = clean(form.get("reference"), 80);
      const currency = clean(form.get("currency"), 3).toUpperCase() || "USD";
      const subtotal = Number(form.get("subtotal"));
      const freight = Number(form.get("freight") || 0);
      const duties = Number(form.get("duties") || 0);
      const otherCosts = Number(form.get("otherCosts") || 0);
      const expectedAt = dateOrNull(clean(form.get("expectedAt"), 20));
      const notes = clean(form.get("notes"), 1000);
      if (!supplierId || !reference || !Number.isFinite(subtotal) || subtotal < 0 || [freight, duties, otherCosts].some((n) => !Number.isFinite(n) || n < 0)) throw new Error("Enter a supplier, reference and valid non-negative purchase costs.");
      const supplier = await prisma.supplier.findFirst({ where: { id: supplierId, shop } });
      if (!supplier) throw new Error("Supplier not found for this Shopify store.");
      await prisma.purchaseOrder.create({ data: { shop, supplierId, reference, currency, subtotal, freight, duties, otherCosts, expectedAt, notes: notes || null, status: "draft" } });
      return { ok: true, message: "Purchase order draft created. It has not been sent to the supplier." };
    }
    if (intent === "po-status") {
      const id = clean(form.get("id"), 80);
      const status = clean(form.get("status"), 30);
      if (!["draft", "ordered", "partially_received", "received", "cancelled"].includes(status)) throw new Error("Invalid purchase order status.");
      const result = await prisma.purchaseOrder.updateMany({ where: { id, shop }, data: { status } });
      if (!result.count) throw new Error("Purchase order not found.");
      return { ok: true, message: "Purchase order status updated." };
    }
    if (intent === "settlement") {
      const channel = clean(form.get("channel"), 60);
      const externalRef = clean(form.get("externalRef"), 120);
      const currency = clean(form.get("currency"), 3).toUpperCase() || "USD";
      const expectedAmount = Number(form.get("expectedAmount"));
      const receivedAmount = Number(form.get("receivedAmount"));
      const settlementDate = dateOrNull(clean(form.get("settlementDate"), 20)) ?? new Date();
      const notes = clean(form.get("notes"), 1000);
      if (!channel || !externalRef || ![expectedAmount, receivedAmount].every((n) => Number.isFinite(n) && n >= 0)) throw new Error("Enter a channel, payout reference and valid expected and received amounts.");
      const difference = Math.abs(receivedAmount - expectedAmount);
      const status = difference < 0.01 ? "matched" : receivedAmount < expectedAmount ? "short" : "over";
      await prisma.settlementRecord.upsert({
        where: { shop_channel_externalRef: { shop, channel, externalRef } },
        create: { shop, channel, externalRef, currency, expectedAmount, receivedAmount, settlementDate, status, notes: notes || null },
        update: { currency, expectedAmount, receivedAmount, settlementDate, status, notes: notes || null },
      });
      return { ok: true, message: status === "matched" ? "Payout recorded as matched." : `Payout recorded for review (${status}).` };
    }
    if (intent === "settlement-import") {
      const file: any = form.get("file");
      if (!file || typeof file.text !== "function" || !String(file.name ?? "").toLowerCase().endsWith(".csv")) throw new Error("Choose a payout CSV file.");
      const parsed = parseCsv(await file.text());
      if (parsed.length < 2) throw new Error("The payout CSV has no data rows.");
      const headers = parsed[0].map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ""));
      const index = (...names: string[]) => headers.findIndex((h) => names.includes(h));
      const channelIndex = index("channel","provider","source","paymentprovider");
      const refIndex = index("payoutid","payoutreference","reference","externalref","transactionid");
      const expectedIndex = index("expectedamount","expected","grossamount","payoutamount");
      const receivedIndex = index("receivedamount","received","netamount","bankamount","amount");
      const dateIndex = index("date","settlementdate","payoutdate");
      const currencyIndex = index("currency","currencycode");
      if (refIndex < 0 || receivedIndex < 0) throw new Error("CSV needs a payout reference and received/amount column. Expected amount is optional.");
      const rows = parsed.slice(1, 501);
      let imported = 0;
      for (const cells of rows) {
        const channel = channelIndex >= 0 ? String(cells[channelIndex] ?? "").trim().slice(0,60) : "Imported payout";
        const externalRef = String(cells[refIndex] ?? "").trim().slice(0,120);
        const receivedAmount = Number(String(cells[receivedIndex] ?? "").replace(/[$, ]/g,""));
        const expectedRaw = expectedIndex >= 0 ? String(cells[expectedIndex] ?? "").trim() : "";
        const expectedAmount = expectedRaw ? Number(expectedRaw.replace(/[$, ]/g,"")) : receivedAmount;
        const currency = currencyIndex >= 0 ? String(cells[currencyIndex] ?? "").trim().toUpperCase().slice(0,3) : "USD";
        const dateText = dateIndex >= 0 ? String(cells[dateIndex] ?? "").trim() : "";
        const settlementDate = dateText ? new Date(dateText) : new Date();
        if (!externalRef || !Number.isFinite(receivedAmount) || receivedAmount < 0 || !Number.isFinite(expectedAmount) || expectedAmount < 0 || Number.isNaN(settlementDate.getTime())) continue;
        const status = Math.abs(receivedAmount - expectedAmount) < 0.01 ? "matched" : receivedAmount < expectedAmount ? "short" : "over";
        await prisma.settlementRecord.upsert({
          where: { shop_channel_externalRef: { shop, channel, externalRef } },
          create: { shop, channel, externalRef, currency: currency || "USD", expectedAmount, receivedAmount, settlementDate, status, notes: "Imported from payout CSV" },
          update: { currency: currency || "USD", expectedAmount, receivedAmount, settlementDate, status, notes: "Updated from payout CSV" },
        });
        imported++;
      }
      if (!imported) throw new Error("No valid payout rows found. Check your reference, amount and date columns.");
      return { ok: true, message: `Imported or updated ${imported} payout records. ${rows.length > 500 ? "Only the first 500 data rows were processed." : ""}` };
    }
    if (intent === "settlement-status") {
      const id = clean(form.get("id"), 80);
      const status = clean(form.get("status"), 30);
      if (!["matched", "needs_review"].includes(status)) throw new Error("Invalid reconciliation status.");
      const result = await prisma.settlementRecord.updateMany({ where: { id, shop }, data: { status } });
      if (!result.count) throw new Error("Payout record not found.");
      return { ok: true, message: "Payout review status updated." };
    }
    return { ok: false, message: "Unknown operations action." };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "Could not save this record." };
  }
};

export default function Operations() {
  const d = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  return <s-page heading="Suppliers, purchasing & payouts">
    {result && <s-section><s-banner tone={result.ok ? "success" : "critical"}>{result.message}</s-banner></s-section>}
    <s-section><s-banner tone="info" heading="Merchant-controlled operations">Manage supplier records, draft purchase orders and reconcile payout amounts. Records are isolated to this Shopify store. Purchase orders are not emailed or sent, inventory is not changed, and payout data is entered or updated by you; no payment provider is automatically connected on this page.</s-banner></s-section>
    <s-grid gridTemplateColumns="repeat(2,minmax(0,1fr))" gap="base">
      <s-grid-item><s-section heading="Suppliers"><s-heading>{d.supplierCount}</s-heading></s-section></s-grid-item>
      <s-grid-item><s-section heading="Open purchase orders"><s-heading>{d.openPOs}</s-heading><s-text>{money(d.outstandingPOValue,d.currency)} recorded total (currency should be consistent)</s-text></s-section></s-grid-item>
      <s-grid-item><s-section heading="Payouts needing review"><s-heading>{d.unmatched.length}</s-heading></s-section></s-grid-item>
      <s-grid-item><s-section heading="Net payout variance"><s-heading>{money(d.payoutVariance,d.currency)}</s-heading><s-text>Received minus expected; mixed currencies are not converted</s-text></s-section></s-grid-item>
    </s-grid>
    <s-section heading="Cash-flow overview · store currency only"><s-grid gridTemplateColumns="repeat(2,minmax(0,1fr))" gap="base"><s-grid-item><s-section heading="Expected payouts recorded"><s-heading>{money(d.payoutExpected,d.currency)}</s-heading></s-section></s-grid-item><s-grid-item><s-section heading="Payouts received"><s-heading>{money(d.payoutReceived,d.currency)}</s-heading></s-section></s-grid-item><s-grid-item><s-section heading="Payout variance"><s-heading>{money(d.payoutVariance,d.currency)}</s-heading></s-section></s-grid-item><s-grid-item><s-section heading="PO commitments due in 30 days"><s-heading>{money(d.upcomingCommitments,d.currency)}</s-heading><s-text>{d.upcomingPOs} purchase orders with expected delivery dates</s-text></s-section></s-grid-item></s-grid><s-paragraph>This is a partial cash planning view from manually recorded payouts and purchase orders. It is not a bank balance or a complete cash-flow forecast. Only records in the Shopify store currency are included in payout totals.</s-paragraph></s-section>
    <s-section heading="Add or update supplier">
      <Form method="post"><input type="hidden" name="intent" value="supplier"/><s-stack direction="block" gap="base">
        <s-text-field label="Supplier name" name="name" required/><s-text-field label="Email (optional)" name="email" type="email"/><s-text-field label="Supplier currency" name="currency" value={d.currency} maxlength="3"/><s-text-field label="Notes" name="notes"/><s-button submit variant="primary">Save supplier</s-button>
      </s-stack></Form>
      {d.suppliers.length > 0 && <s-table><s-table-header-row><s-table-header>Supplier</s-table-header><s-table-header>Email</s-table-header><s-table-header>Currency</s-table-header></s-table-header-row><s-table-body>{d.suppliers.map((s) => <s-table-row key={s.id}><s-table-cell>{s.name}</s-table-cell><s-table-cell>{s.email || "—"}</s-table-cell><s-table-cell>{s.currency}</s-table-cell></s-table-row>)}</s-table-body></s-table>}
    </s-section>
    <s-section heading="Create purchase-order draft">
      {d.suppliers.length === 0 ? <s-paragraph>Add a supplier before creating a purchase order.</s-paragraph> : <Form method="post"><input type="hidden" name="intent" value="purchase-order"/><s-stack direction="block" gap="base">
        <s-select label="Supplier" name="supplierId" required>{d.suppliers.map((s) => <s-option key={s.id} value={s.id}>{s.name}</s-option>)}</s-select>
        <s-text-field label="PO reference" name="reference" required/><s-text-field label="Currency" name="currency" value={d.currency} maxlength="3"/>
        <s-number-field label="Items subtotal" name="subtotal" min="0" step="0.01" required/><s-number-field label="Freight" name="freight" min="0" step="0.01"/><s-number-field label="Duties" name="duties" min="0" step="0.01"/><s-number-field label="Other landed costs" name="otherCosts" min="0" step="0.01"/>
        <s-date-field label="Expected delivery" name="expectedAt"/><s-text-field label="Notes" name="notes"/><s-button submit variant="primary">Create draft PO</s-button>
      </s-stack></Form>}
    </s-section>
    <s-section heading="Purchase orders">
      {d.purchaseOrders.length === 0 ? <s-paragraph>No purchase orders yet.</s-paragraph> : <s-table><s-table-header-row><s-table-header>Reference / supplier</s-table-header><s-table-header>Status</s-table-header><s-table-header>Total landed cost</s-table-header><s-table-header>Expected</s-table-header><s-table-header>Update status</s-table-header></s-table-header-row><s-table-body>{d.purchaseOrders.map((po) => <s-table-row key={po.id}><s-table-cell>{po.reference} · {po.supplier.name}</s-table-cell><s-table-cell>{po.status}</s-table-cell><s-table-cell>{money(po.subtotal+po.freight+po.duties+po.otherCosts,po.currency)}</s-table-cell><s-table-cell>{po.expectedAt ? new Date(po.expectedAt).toLocaleDateString() : "—"}</s-table-cell><s-table-cell><Form method="post"><input type="hidden" name="intent" value="po-status"/><input type="hidden" name="id" value={po.id}/><s-select label="Status" name="status" value={po.status}><s-option value="draft">Draft</s-option><s-option value="ordered">Ordered</s-option><s-option value="partially_received">Partially received</s-option><s-option value="received">Received</s-option><s-option value="cancelled">Cancelled</s-option></s-select><s-button submit>Update</s-button></Form></s-table-cell></s-table-row>)}</s-table-body></s-table>}
    </s-section>
    <s-section heading="Import payout CSV"><Form method="post" encType="multipart/form-data"><input type="hidden" name="intent" value="settlement-import"/><s-stack direction="block" gap="base"><input type="file" name="file" accept=".csv,text/csv" required/><s-button submit>Import payout CSV</s-button></s-stack></Form><s-paragraph>Required columns: payout reference and received amount. Optional: expected amount, channel/provider, currency and settlement date. Imports are capped at 500 rows per file. Missing expected amounts are set equal to received and marked matched, so use a provider export with expected amounts for meaningful variance checks.</s-paragraph></s-section>
    <s-section heading="Record Shopify / payment-provider payout">
      <Form method="post"><input type="hidden" name="intent" value="settlement"/><s-stack direction="block" gap="base">
        <s-text-field label="Channel (e.g. Shopify Payments, PayPal)" name="channel" required/><s-text-field label="Payout reference" name="externalRef" required/><s-text-field label="Currency" name="currency" value={d.currency} maxlength="3"/>
        <s-number-field label="Expected payout" name="expectedAmount" min="0" step="0.01" required/><s-number-field label="Amount received" name="receivedAmount" min="0" step="0.01" required/><s-date-field label="Settlement date" name="settlementDate"/><s-text-field label="Notes" name="notes"/><s-button submit variant="primary">Reconcile payout</s-button>
      </s-stack></Form>
    </s-section>
    <s-section heading="Payout reconciliation history">
      {d.settlements.length === 0 ? <s-paragraph>No payout records yet. Add the expected payout and bank-received amount to begin reconciliation.</s-paragraph> : <s-table><s-table-header-row><s-table-header>Channel / reference</s-table-header><s-table-header>Date</s-table-header><s-table-header>Expected</s-table-header><s-table-header>Received</s-table-header><s-table-header>Variance</s-table-header><s-table-header>Status</s-table-header></s-table-header-row><s-table-body>{d.settlements.map((p) => <s-table-row key={p.id}><s-table-cell>{p.channel} · {p.externalRef}</s-table-cell><s-table-cell>{new Date(p.settlementDate).toLocaleDateString()}</s-table-cell><s-table-cell>{money(p.expectedAmount,p.currency)}</s-table-cell><s-table-cell>{money(p.receivedAmount,p.currency)}</s-table-cell><s-table-cell>{money(p.receivedAmount-p.expectedAmount,p.currency)}</s-table-cell><s-table-cell><Form method="post"><input type="hidden" name="intent" value="settlement-status"/><input type="hidden" name="id" value={p.id}/><s-select label="Review status" name="status" value={p.status}><s-option value="needs_review">Needs review</s-option><s-option value="matched">Matched</s-option></s-select><s-button submit>Save</s-button></Form>{p.status}</s-table-cell></s-table-row>)}</s-table-body></s-table>}
    </s-section>
    <s-section slot="aside" heading="Reconciliation limitations"><s-paragraph>These are operational records and amount comparisons, not bank-feed reconciliation. Currency totals are displayed per record; the headline variance is only meaningful when all records share the store currency. No carrier, bank or payment provider API credentials are configured here.</s-paragraph></s-section>
  </s-page>;
}
export const headers: HeadersFunction = (args) => boundary.headers(args);
