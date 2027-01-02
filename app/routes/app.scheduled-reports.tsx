import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Form, useActionData, useLoaderData } from "react-router";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import prisma from "../db.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const [report, shopResponse] = await Promise.all([
    prisma.scheduledExecutiveReport.findUnique({ where: { shop: session.shop } }),
    admin.graphql("#graphql query ScheduledReportCurrency { shop { currencyCode } }"),
  ]);
  const shopBody = await shopResponse.json();
  return {
    report: report ? { recipientEmail: report.recipientEmail, cadence: report.cadence, enabled: report.enabled, currency: report.currency, lastSentAt: report.lastSentAt?.toISOString() ?? null, lastError: report.lastError } : null,
    currency: shopBody.data?.shop?.currencyCode ?? "USD",
    deliveryConfigured: Boolean(process.env.RESEND_API_KEY && process.env.REPORTS_FROM_EMAIL && process.env.CRON_SECRET),
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const form = await request.formData();
  if (String(form.get("intent") ?? "save") === "disable") {
    await prisma.scheduledExecutiveReport.updateMany({ where: { shop: session.shop }, data: { enabled: false } });
    return { ok: true, message: "Scheduled executive emails paused." };
  }
  const recipientEmail = String(form.get("recipientEmail") ?? "").trim().toLowerCase();
  const cadence = String(form.get("cadence") ?? "weekly");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipientEmail)) return { ok: false, message: "Enter a valid recipient email address." };
  if (cadence !== "daily" && cadence !== "weekly") return { ok: false, message: "Choose daily or weekly delivery." };
  const shopResponse = await admin.graphql("#graphql query ScheduledReportCurrency { shop { currencyCode } }");
  const shopBody = await shopResponse.json();
  const currency = String(shopBody.data?.shop?.currencyCode ?? "USD");
  await prisma.scheduledExecutiveReport.upsert({
    where: { shop: session.shop },
    create: { shop: session.shop, recipientEmail, cadence, currency, enabled: true },
    update: { recipientEmail, cadence, currency, enabled: true, lastError: null },
  });
  return { ok: true, message: "Executive email schedule saved. Delivery starts after email and cron settings are configured." };
};

export default function ScheduledExecutiveReports() {
  const data = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  return <s-page heading="Scheduled executive reports">
    <s-section>
      <s-paragraph>Receive a recurring email with your latest saved 30-day ProfitPilot snapshot. This is a management summary, not an audited statement. Detailed CSV exports remain available in Profit &amp; Loss Reports.</s-paragraph>
      {result && <s-banner tone={result.ok ? "success" : "critical"}>{result.message}</s-banner>}
      {data.deliveryConfigured
        ? <s-banner tone="success" heading="Email delivery settings detected">The scheduler has the required environment settings. Your sender domain must also be verified with Resend.</s-banner>
        : <s-banner tone="warning" heading="Email delivery needs environment setup">Add RESEND_API_KEY, REPORTS_FROM_EMAIL and CRON_SECRET to this Vercel environment, then redeploy. Configure a verified sender address in Resend.</s-banner>}
      <Form method="post">
        <input type="hidden" name="intent" value="save" />
        <s-stack direction="block" gap="base">
          <label htmlFor="executive-report-email">Recipient email</label>
          <input id="executive-report-email" name="recipientEmail" type="email" required defaultValue={data.report?.recipientEmail ?? ""} />
          <label htmlFor="executive-report-cadence">Frequency</label>
          <select id="executive-report-cadence" name="cadence" defaultValue={data.report?.cadence === "daily" ? "daily" : "weekly"}>
            <option value="daily">Daily</option><option value="weekly">Weekly</option>
          </select>
          <s-button type="submit" variant="primary">Save email schedule</s-button>
        </s-stack>
      </Form>
    </s-section>
    <s-section heading="Schedule status">
      {data.report ? <>
        <s-badge tone={data.report.enabled ? "success" : "warning"}>{data.report.enabled ? "Enabled" : "Paused"}</s-badge>
        <s-paragraph>{data.report.cadence} · {data.report.recipientEmail} · {data.report.currency}</s-paragraph>
        <s-paragraph>Last sent: {data.report.lastSentAt ? new Date(data.report.lastSentAt).toLocaleString() : "Not sent yet"}</s-paragraph>
        {data.report.lastError && <s-banner tone="warning" heading="Latest delivery issue">{data.report.lastError}</s-banner>}
        {data.report.enabled && <Form method="post"><input type="hidden" name="intent" value="disable" /><s-button type="submit" variant="secondary">Pause scheduled emails</s-button></Form>}
      </> : <s-paragraph>No scheduled report has been configured for this store.</s-paragraph>}
    </s-section>
    <s-section slot="aside" heading="Included in each email">
      <s-unordered-list>
        <s-list-item>Product revenue and estimated profit</s-list-item>
        <s-list-item>Estimated margin</s-list-item>
        <s-list-item>Recorded shipping and payment fees</s-list-item>
        <s-list-item>Refund rate and snapshot date</s-list-item>
      </s-unordered-list>
      <s-link href="/app/reports">Download detailed CSV report</s-link>
    </s-section>
  </s-page>;
}
export const headers: HeadersFunction = (args) => boundary.headers(args);
