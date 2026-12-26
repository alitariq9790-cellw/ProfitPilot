import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Form, redirect, useActionData, useLoaderData } from "react-router";
import { authenticate } from "../shopify.server";
import prisma from "../db.server";
import { parseHistoricalMeasurementCsvs } from "../lib/measurement-import.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const dataset = await prisma.measurementImport.findUnique({ where: { shop: session.shop } });
  const url = new URL(request.url);
  return {
    success: url.searchParams.get("success") === "1",
    cleared: url.searchParams.get("cleared") === "1",
    dataset: dataset ? {
      id: dataset.id, currency: dataset.currency, startDate: dataset.startDate.toISOString().slice(0, 10),
      endDate: dataset.endDate.toISOString().slice(0, 10), orderCount: dataset.orderCount,
      spendRowCount: dataset.spendRowCount, warnings: dataset.warnings as string[], updatedAt: dataset.updatedAt.toISOString(),
    } : null,
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const form = await request.formData();
  if (String(form.get("intent") ?? "") === "clear") {
    await prisma.measurementImport.deleteMany({ where: { shop: session.shop } });
    return redirect("/app/measurement-import?cleared=1");
  }
  const getCsv = async (name: string) => {
    const file = form.get(name);
    if (!(file instanceof File) || file.size === 0) throw new Response(`Please select the ${name} CSV file.`, { status: 400 });
    if (file.size > 5 * 1024 * 1024) throw new Response(`${name} exceeds the 5 MB limit.`, { status: 413 });
    return file.text();
  };
  try {
    const [ordersCsv, metaCsv, googleCsv] = await Promise.all([getCsv("orders"), getCsv("meta"), getCsv("google")]);
    const parsed = parseHistoricalMeasurementCsvs({ ordersCsv, metaCsv, googleCsv });
    await prisma.measurementImport.upsert({
      where: { shop: session.shop },
      create: {
        shop: session.shop, currency: parsed.currency, startDate: new Date(`${parsed.startDate}T00:00:00.000Z`),
        endDate: new Date(`${parsed.endDate}T00:00:00.000Z`), orderCount: parsed.orderCount,
        spendRowCount: parsed.spendRowCount, warnings: parsed.warnings, data: parsed,
      },
      update: {
        currency: parsed.currency, startDate: new Date(`${parsed.startDate}T00:00:00.000Z`),
        endDate: new Date(`${parsed.endDate}T00:00:00.000Z`), orderCount: parsed.orderCount,
        spendRowCount: parsed.spendRowCount, warnings: parsed.warnings, data: parsed,
      },
    });
    return redirect("/app/measurement-import?success=1");
  } catch (error) {
    if (error instanceof Response) throw error;
    return { error: error instanceof Error ? error.message : "Unable to import these CSV files." };
  }
};

export default function MeasurementImport() {
  const { dataset, success, cleared } = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  return (
    <s-page heading="Historical measurement data">
      <s-section>
        <s-paragraph>Import a merchant's historical Shopify orders and daily Meta and Google advertising spend. The files are normalized and stored separately from live orders, expenses and profit dashboards. No customer names, emails, phone numbers or street addresses are required.</s-paragraph>
        <s-banner tone="info" heading="Prepare three CSV exports">Export the same 12-month date range. Use one store currency. Shopify needs order ID, created date, total, currency and preferably refunded amount and shipping country/province. Meta and Google need daily date, spend/cost and currency.</s-banner>
        {success && <s-banner tone="success" heading="Import saved">Historical data has been saved separately. You can review its coverage below.</s-banner>}
        {cleared && <s-banner tone="success" heading="Historical data removed">Measurement Lab has switched back to connected Shopify and advertising data.</s-banner>}
        {actionData && "error" in actionData && <s-banner tone="critical" heading="Import failed">{actionData.error}</s-banner>}
        <Form method="post" encType="multipart/form-data">
          <s-stack direction="block" gap="base">
            <s-box>
              <s-text type="strong">Shopify orders CSV</s-text>
              <input type="file" name="orders" accept=".csv,text/csv" required />
            </s-box>
            <s-box>
              <s-text type="strong">Meta Ads daily spend CSV</s-text>
              <input type="file" name="meta" accept=".csv,text/csv" required />
            </s-box>
            <s-box>
              <s-text type="strong">Google Ads daily spend CSV</s-text>
              <input type="file" name="google" accept=".csv,text/csv" required />
            </s-box>
            <s-button type="submit" variant="primary">Validate and import CSVs</s-button>
          </s-stack>
        </Form>
      </s-section>
      <s-section heading="Imported dataset">
        {dataset ? <>
          <s-grid gridTemplateColumns="repeat(2, minmax(0, 1fr))" gap="base">
            <s-grid-item><s-box border="base" borderRadius="base" padding="base"><s-text color="subdued">Orders</s-text><s-heading>{dataset.orderCount.toLocaleString()}</s-heading></s-box></s-grid-item>
            <s-grid-item><s-box border="base" borderRadius="base" padding="base"><s-text color="subdued">Daily spend rows</s-text><s-heading>{dataset.spendRowCount.toLocaleString()}</s-heading></s-box></s-grid-item>
            <s-grid-item><s-box border="base" borderRadius="base" padding="base"><s-text color="subdued">Currency</s-text><s-heading>{dataset.currency}</s-heading></s-box></s-grid-item>
            <s-grid-item><s-box border="base" borderRadius="base" padding="base"><s-text color="subdued">Date range</s-text><s-heading>{dataset.startDate} – {dataset.endDate}</s-heading></s-box></s-grid-item>
          </s-grid>
          {(dataset.warnings ?? []).map((warning) => <s-banner key={warning} tone="warning">{warning}</s-banner>)}
          <s-text color="subdued">Last imported: {new Date(dataset.updatedAt).toLocaleString()}</s-text>
          <Form method="post"><input type="hidden" name="intent" value="clear" /><s-button type="submit" variant="secondary">Remove import and use live Shopify data</s-button></Form>
        </> : <s-paragraph>No historical dataset imported yet.</s-paragraph>}
      </s-section>
      <s-section slot="aside" heading="Data safety">
        <s-unordered-list>
          <s-list-item>Each import is isolated to the authenticated Shopify shop.</s-list-item>
          <s-list-item>Raw CSV files are parsed in memory and are not retained.</s-list-item>
          <s-list-item>Only aggregated daily revenue by region and daily channel spend are stored.</s-list-item>
          <s-list-item>Re-importing replaces the prior historical dataset for this shop; it does not add historical sales to live profit reporting.</s-list-item>
        </s-unordered-list>
      </s-section>
    </s-page>
  );
}
