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
  return { expenses, currency: shopResponse?.data?.shop?.currencyCode ?? "USD" };
};
export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const form = await request.formData();
  const intent = String(form.get("intent") ?? "manual");
  try {
    if (intent === "import") {
      const file: any = form.get("file");
      if (!file || typeof file.text !== "function" || !String(file.name ?? "").toLowerCase().endsWith(".csv")) throw new Error("Choose a carrier invoice CSV file.");
      const parsed = parseCsv(await file.text());
      if (parsed.length < 2) throw new Error("The CSV has no data rows.");
      const headers = parsed[0].map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ""));
      const dateIndex = headers.findIndex((h) => ["date","shipdate","invoicedate","transactiondate"].includes(h));
      const descriptionIndex = headers.findIndex((h) => ["description","shipment","trackingnumber","trackingid","reference","service"].includes(h));
      const amountIndex = headers.findIndex((h) => ["amount","cost","shippingcost","total","charge","netamount"].includes(h));
      if (amountIndex < 0) throw new Error("CSV needs an Amount, Cost, Shipping Cost, Total or Charge column.");
      const records = parsed.slice(1).map((cells, index) => {
        const amount = Number(String(cells[amountIndex] ?? "").replace(/[$, ]/g, ""));
        const date = dateIndex >= 0 ? parseDate(cells[dateIndex] ?? "") : new Date();
        const description = descriptionIndex >= 0 ? String(cells[descriptionIndex] ?? "").slice(0, 100) : `Carrier invoice row ${index + 1}`;
        if (!Number.isFinite(amount) || amount <= 0 || !date) return null;
        return { shop: session.shop, description: `Carrier import · ${description || `row ${index + 1}`}`, category: "Shipping", amount, incurredAt: date };
      }).filter(Boolean) as { shop: string; description: string; category: string; amount: number; incurredAt: Date }[];
      if (!records.length) throw new Error("No valid positive shipping charges were found. Check the date and amount columns.");
      if (records.length > 1000) throw new Error("Import is limited to 1,000 rows at a time.");
      await prisma.expense.createMany({ data: records });
      return { ok: true, message: `Imported ${records.length} shipping cost rows. Check the preview below; duplicate rows are not automatically detected.` };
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
  const total = d.expenses.reduce((sum, e) => sum + e.amount, 0);
  return <s-page heading="Shipping cost management">
    {result && <s-section><s-banner tone={result.ok ? "success" : "critical"}>{result.message}</s-banner></s-section>}
    <s-section><s-banner tone="info" heading="Carrier invoice import">Import CSV exports from your shipping carrier or fulfillment provider. Map date, description/reference and amount columns. Imported charges are saved as Shipping expenses and included in ProfitPilot expense reporting. This is a file-based import, not a live carrier API connection; carrier API integrations require provider credentials.</s-banner></s-section>
    <s-grid gridTemplateColumns="repeat(2,minmax(0,1fr))" gap="base"><s-grid-item><s-section heading="Recorded shipping costs"><s-heading>{money(total,d.currency)}</s-heading><s-text>Latest 200 records</s-text></s-section></s-grid-item><s-grid-item><s-section heading="Imported / recorded rows"><s-heading>{d.expenses.length}</s-heading></s-section></s-grid-item></s-grid>
    <s-section heading="Import carrier invoice CSV"><Form method="post" encType="multipart/form-data"><input type="hidden" name="intent" value="import"/><s-stack direction="block" gap="base"><input type="file" name="file" accept=".csv,text/csv" required/><s-button submit variant="primary">Import shipping costs</s-button></s-stack></Form><s-paragraph>Expected columns: date (optional), description/reference (optional), amount/cost/charge (required). Currency must match your Shopify store currency; the import does not convert currencies.</s-paragraph></s-section>
    <s-section heading="Add a shipping charge manually"><Form method="post"><input type="hidden" name="intent" value="manual"/><s-stack direction="block" gap="base"><s-text-field label="Carrier / shipment description" name="description" required/><s-number-field label={`Cost (${d.currency})`} name="amount" min="0.01" step="0.01" required/><s-date-field label="Charge date" name="date"/><s-button submit variant="primary">Save shipping cost</s-button></s-stack></Form></s-section>
    <s-section heading="Shipping cost history">{d.expenses.length ? <s-table><s-table-header-row><s-table-header>Description</s-table-header><s-table-header>Date</s-table-header><s-table-header>Cost</s-table-header></s-table-header-row><s-table-body>{d.expenses.map(e=><s-table-row key={e.id}><s-table-cell>{e.description}</s-table-cell><s-table-cell>{new Date(e.incurredAt).toLocaleDateString()}</s-table-cell><s-table-cell>{money(e.amount,d.currency)}</s-table-cell></s-table-row>)}</s-table-body></s-table> : <s-paragraph>No shipping costs recorded yet.</s-paragraph>}</s-section>
    <s-section slot="aside" heading="Important"><s-paragraph>Imported costs are recorded as operating expenses; they are not matched automatically to individual Shopify orders. Remove duplicates from the expense manager if you import the same carrier invoice twice. Actual carrier API sync, label rates and shipment-level matching remain provider-specific work.</s-paragraph></s-section>
  </s-page>;
}
export const headers: HeadersFunction = (args) => boundary.headers(args);
