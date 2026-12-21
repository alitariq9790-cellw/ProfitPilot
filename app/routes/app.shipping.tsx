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
    else if ((ch === "\n" || ch === "\r") && !quoted) {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell.trim()); cell = "";
      if (row.some(Boolean)) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell.trim()); if (row.some(Boolean)) rows.push(row);
  return rows;
}
function parseDate(value: string) {
  if (!value) return new Date();
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}
export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const [expenses, shopResponse] = await Promise.all([
    prisma.expense.findMany({ where: { shop: session.shop, category: "Shipping" }, orderBy: { incurredAt: "desc" }, take: 200 }),
    admin.graphql("#graphql query ShippingCostCurrency { shop { currencyCode } }").then((r: Response) => r.json()).catch(() => null),
  ]);
  return {
    expenses,
    currency: shopResponse?.data?.shop?.currencyCode ?? "USD",
    linkedCount: expenses.filter((expense) => Boolean(expense.orderId)).length,
    unlinkedCount: expenses.filter((expense) => !expense.orderId).length,
    linkedTotal: expenses.filter((expense) => Boolean(expense.orderId) && (!expense.currencyCode || expense.currencyCode === (shopResponse?.data?.shop?.currencyCode ?? "USD"))).reduce((sum, expense) => sum + expense.amount, 0),
    unlinkedTotal: expenses.filter((expense) => !expense.orderId && (!expense.currencyCode || expense.currencyCode === (shopResponse?.data?.shop?.currencyCode ?? "USD"))).reduce((sum, expense) => sum + expense.amount, 0),
  };
};
export const action = async ({ request }: ActionFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const form = await request.formData();
  const intent = String(form.get("intent") ?? "manual");
  try {
    if (intent === "link") {
      const expenseId = String(form.get("expenseId") ?? "");
      const orderName = String(form.get("orderName") ?? "").trim().slice(0, 80);
      if (!expenseId || !orderName) throw new Error("Select a shipping charge and enter a Shopify order name.");
      const expense = await prisma.expense.findFirst({ where: { id: expenseId, shop: session.shop, category: "Shipping", orderId: null } });
      if (!expense) throw new Error("This shipping charge is no longer available for matching.");
      const escapedName = orderName.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
      const response = await admin.graphql("#graphql query MatchOneShippingOrder($query: String!) { orders(first: 10, query: $query) { edges { node { id name } } } }", { variables: { query: \`name:"\${escapedName}"\` } });
      const body = await response.json();
      const matches = (body.data?.orders?.edges || []).map((edge: any) => edge.node).filter((order: any) => order.name === orderName);
      if (matches.length !== 1) throw new Error(matches.length ? "More than one exact order matched. Use the unique Shopify order name." : "No exact Shopify order name was found.");
      const result = await prisma.expense.updateMany({ where: { id: expenseId, shop: session.shop, orderId: null }, data: { orderId: String(matches[0].id), orderName: String(matches[0].name) } });
      if (!result.count) throw new Error("This shipping charge was matched by another request. Refresh and try again.");
      return { ok: true, message: \`Shipping charge linked to \${orderName}.\` };
    }
    if (intent === "import") {
      const file: any = form.get("file");
      if (!file || typeof file.text !== "function" || !String(file.name ?? "").toLowerCase().endsWith(".csv")) throw new Error("Choose a carrier invoice CSV file.");
      const parsed = parseCsv(await file.text());
      if (parsed.length < 2) throw new Error("The CSV has no data rows.");
      const headers = parsed[0].map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ""));
      const dateIndex = headers.findIndex((h) => ["date","shipdate","invoicedate","transactiondate"].includes(h));
      const descriptionIndex = headers.findIndex((h) => ["description","shipment","trackingnumber","trackingid","reference","service"].includes(h));
      const amountIndex = headers.findIndex((h) => ["amount","cost","shippingcost","total","charge","netamount"].includes(h));
      const orderIndex = headers.findIndex((h) => ["order","ordername","ordernumber","shopifyorder"].includes(h));
      const trackingIndex = headers.findIndex((h) => ["trackingcode","trackingnumber","trackingid","waybill"].includes(h));
      const referenceIndex = headers.findIndex((h) => ["externalref","invoicelineid","transactionid","referenceid"].includes(h));
      const currencyIndex = headers.findIndex((h) => ["currency","currencycode"].includes(h));
      if (amountIndex < 0) throw new Error("CSV needs an Amount, Cost, Shipping Cost, Total or Charge column.");
      const rawRows = parsed.slice(1).map((cells, index) => {
        const amount = Number(String(cells[amountIndex] ?? "").replace(/[$, ]/g, ""));
        const date = dateIndex >= 0 ? parseDate(cells[dateIndex] ?? "") : new Date();
        const description = descriptionIndex >= 0 ? String(cells[descriptionIndex] ?? "").slice(0, 100) : `Carrier invoice row ${index + 1}`;
        const orderName = orderIndex >= 0 ? String(cells[orderIndex] ?? "").trim().slice(0, 80) : "";
        const trackingCode = trackingIndex >= 0 ? String(cells[trackingIndex] ?? "").trim().slice(0, 120) : "";
        const externalRef = referenceIndex >= 0 ? String(cells[referenceIndex] ?? "").trim().slice(0, 160) : trackingCode;
        const currencyCode = currencyIndex >= 0 ? String(cells[currencyIndex] ?? "").trim().toUpperCase().slice(0, 3) : null;
        if (!Number.isFinite(amount) || amount <= 0 || !date) return null;
        return { shop: session.shop, description: `Carrier import · ${description || `row ${index + 1}`}`, category: "Shipping", amount, incurredAt: date, orderName: orderName || null, trackingCode: trackingCode || null, externalRef: externalRef || null, currencyCode };
      }).filter(Boolean) as Array<{ shop: string; description: string; category: string; amount: number; incurredAt: Date; orderName: string | null; trackingCode: string | null; externalRef: string | null; currencyCode: string | null }>;
      if (!rawRows.length) throw new Error("No valid positive shipping charges were found. Check the date and amount columns.");
      if (rawRows.length > 1000) throw new Error("Import is limited to 1,000 rows at a time.");
      const orderNames = [...new Set(rawRows.map((row) => row.orderName).filter((name): name is string => Boolean(name)))];
      const orderIds = new Map<string, string>();
      for (let offset = 0; offset < orderNames.length; offset += 50) {
        const batch = orderNames.slice(offset, offset + 50);
        const search = batch.map((name) => `name:"${name.replace(/["\\\\]/g, "\\\\$&")}"`).join(" OR ");
        const response = await admin.graphql("#graphql query MatchShippingOrders($query: String!) { orders(first: 250, query: $query) { edges { node { id name } } } }", { variables: { query: search } });
        const body = await response.json();
        for (const edge of body.data?.orders?.edges || []) orderIds.set(String(edge.node.name), String(edge.node.id));
      }
      let imported = 0;
      let matched = 0;
      let duplicates = 0;
      for (const row of rawRows) {
        const orderId = row.orderName ? orderIds.get(row.orderName) || null : null;
        if (row.externalRef) {
          const where = { shop_externalRef: { shop: session.shop, externalRef: row.externalRef } };
          const existing = await prisma.expense.findUnique({ where });
          if (existing) { duplicates++; continue; }
          await prisma.expense.upsert({ where, create: { ...row, orderId }, update: {} });
        } else {
          await prisma.expense.create({ data: { ...row, orderId } });
        }
        imported++;
        if (orderId) matched++;
      }
      return { ok: true, message: `Imported ${imported} shipping charges; ${matched} matched to Shopify orders, ${rawRows.length - matched} not matched${duplicates ? `, ${duplicates} duplicate references skipped` : ""}.` };
    }
    const description = String(form.get("description") ?? "").trim().slice(0, 120);
    const amount = Number(form.get("amount"));
    const dateText = String(form.get("date") ?? "");
    const date = dateText ? parseDate(dateText) : new Date();
    if (!description || !Number.isFinite(amount) || amount <= 0 || !date) throw new Error("Enter a description, positive cost and valid date.");
    await prisma.expense.create({ data: { shop: session.shop, description, amount, incurredAt: date, category: "Shipping" } });
    return { ok: true, message: "Shipping cost saved." };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "Shipping cost import failed." };
  }
};
function money(value: number, currency: string) { return new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: 2 }).format(value); }
export default function ShippingCosts() {
  const d = useLoaderData<typeof loader>(); const result = useActionData<typeof action>();
  const total = d.expenses.filter((e) => !e.currencyCode || e.currencyCode === d.currency).reduce((sum, e) => sum + e.amount, 0);
  const foreignCurrencyCount = d.expenses.filter((e) => e.currencyCode && e.currencyCode !== d.currency).length;
  return <s-page heading="Shipping cost management">
    {result && <s-section><s-banner tone={result.ok ? "success" : "critical"}>{result.message}</s-banner></s-section>}
    <s-section><s-banner tone="info" heading="Carrier invoice import">Import CSV exports from your shipping carrier or fulfillment provider. Map date, description/reference and amount columns. Imported charges are saved as Shipping expenses and included in ProfitPilot expense reporting. This is a file-based import, not a live carrier API connection; carrier API integrations require provider credentials.</s-banner></s-section>
    <s-grid gridTemplateColumns="repeat(2,minmax(0,1fr))" gap="base"><s-grid-item><s-section heading="Recorded shipping costs"><s-heading>{money(total,d.currency)}</s-heading><s-text>Store-currency total · {foreignCurrencyCount} foreign-currency rows excluded</s-text></s-section></s-grid-item><s-grid-item><s-section heading="Imported / recorded rows"><s-heading>{d.expenses.length}</s-heading><s-text>{d.linkedCount} matched · {d.unlinkedCount} unmatched</s-text></s-section></s-grid-item><s-grid-item><s-section heading="Order-linked carrier cost"><s-heading>{money(d.linkedTotal,d.currency)}</s-heading><s-text>Charges tied to Shopify orders in the latest 200 records</s-text></s-section></s-grid-item><s-grid-item><s-section heading="Needs matching"><s-heading>{money(d.unlinkedTotal,d.currency)}</s-heading><s-text>Unmatched charges in the latest 200 records</s-text></s-section></s-grid-item></s-grid>
    <s-section heading="Import carrier invoice CSV"><Form method="post" encType="multipart/form-data"><input type="hidden" name="intent" value="import"/><s-stack direction="block" gap="base"><input type="file" name="file" accept=".csv,text/csv" required/><s-button submit variant="primary">Import shipping costs</s-button></s-stack></Form><s-paragraph>Supported columns: date, description, order name / order number, tracking number, external reference, currency and amount. Include an Order Name column to match charges to Shopify orders. External references or tracking numbers are used to skip repeat imports. Foreign currencies are stored separately and are not converted automatically.</s-paragraph></s-section>
    <s-section heading="Add a shipping charge manually"><Form method="post"><input type="hidden" name="intent" value="manual"/><s-stack direction="block" gap="base"><s-text-field label="Carrier / shipment description" name="description" required/><s-number-field label={`Cost (${d.currency})`} name="amount" min="0.01" step="0.01" required/><s-date-field label="Charge date" name="date"/><s-button submit variant="primary">Save shipping cost</s-button></s-stack></Form></s-section>
    <s-section heading="Shipping cost history">{d.expenses.length ? <s-table><s-table-header-row><s-table-header>Description</s-table-header><s-table-header>Shopify order</s-table-header><s-table-header>Tracking</s-table-header><s-table-header>Date</s-table-header><s-table-header>Cost</s-table-header></s-table-header-row><s-table-body>{d.expenses.map(e=><s-table-row key={e.id}><s-table-cell>{e.description}</s-table-cell><s-table-cell>{e.orderId ? (e.orderName || "Matched") : <Form method="post"><input type="hidden" name="intent" value="link"/><input type="hidden" name="expenseId" value={e.id}/><s-stack direction="inline" gap="small"><s-text-field label="Shopify order name" name="orderName" defaultValue={e.orderName || ""} required/><s-button submit variant="secondary">Match</s-button></s-stack></Form>}</s-table-cell><s-table-cell>{e.trackingCode || "—"}</s-table-cell><s-table-cell>{new Date(e.incurredAt).toLocaleDateString()}</s-table-cell><s-table-cell>{money(e.amount,e.currencyCode || d.currency)}</s-table-cell></s-table-row>)}</s-table-body></s-table> : <s-paragraph>No shipping costs recorded yet.</s-paragraph>}</s-section>
    <s-section slot="aside" heading="Important"><s-paragraph>Carrier invoice charges are included in expense reporting. Order names are matched against Shopify where possible; unmatched rows can be linked manually using an exact Shopify order name. Foreign currencies are stored separately and are not converted automatically.</s-paragraph></s-section>
  </s-page>;
}
export const headers: HeadersFunction = (args) => boundary.headers(args);
