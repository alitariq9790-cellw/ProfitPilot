import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  await authenticate.admin(request);
  return {};
};

const features = [
  {
    title: "Multi-touch marketing attribution",
    status: "Established · pixel setup required",
    detail: "Compare first-touch, last-touch, linear and configurable weighted attribution using consented Shopify storefront journeys. Explore common campaign paths, linked-order counts and average time from first observed touch to purchase. Orders without linked journeys remain outside pixel-based models.",
    href: "/app/attribution",
    action: "Open attribution",
  },
  {
    title: "Inventory and restocking intelligence",
    status: "Seasonality-aware predictive model added",
    detail: "Forecast uses up to 365 days of Shopify sales, damped trend, product weekday seasonality and store-level monthly seasonality, with a 7/30-day forecast range. Supplier lead times and open PO quantities are not yet deducted.",
    href: "/app/inventory",
    action: "Open inventory intelligence",
  },
  {
    title: "Creative and ad performance",
    status: "Established · Meta ad account required",
    detail: "Compare Meta creatives using previews, spend, purchases, purchase value, ROAS, CTR, CPC, frequency, Meta quality rankings and fatigue signals. Creatives are benchmarked against the connected account median when sample sizes are sufficient; campaign, ad-set and ad trends remain platform-reported.",
    href: "/app/ads",
    action: "Open ad analytics",
  },
  {
    title: "Custom dashboards and SQL reports",
    status: "Foundation available · expansion needed",
    detail: "Build store-specific dashboards with selectable revenue, gross sales, refunds, known COGS, expenses, estimated profit, orders, margin, advertising spend and product-cost coverage widgets. Switch between 7-, 30-, 90- and 365-day views. Run tenant-scoped, read-only SQL report templates including Meta campaign attribution; arbitrary SQL remains disabled for safety.",
    href: "/app/workbench",
    action: "Open analytics workbench",
  },
  {
    title: "Revenue forecasting and profit alerts",
    status: "Directional forecasting · comparison alerts",
    detail: "Project revenue from consecutive Shopify history, surface falling margins, rising blended CAC, unusual expenses and ad spend outpacing revenue. Forecast ranges are directional and profit uses the current recorded-cost margin.",
    href: "/app/forecast",
    action: "Open forecasts and alerts",
  },
  {
    title: "Executive reporting and scheduled email",
    status: "CSV exports · recurring email setup",
    detail: "Download profit-and-loss CSV reports, use custom analytics workspaces, and configure daily or weekly executive summaries. Email delivery requires Resend sender verification and Vercel environment secrets.",
    href: "/app/scheduled-reports",
    action: "Schedule executive reports",
  },
  {
    title: "Marketing, carrier and financial integrations",
    status: "Shopify connected · ad connections optional",
    detail: "Connect advertising accounts, Shippo or EasyPost tracking, Stripe payout reporting and Plaid bank transactions. Provider API keys, account eligibility and permissions are required.",
    href: "/app/integrations",
    action: "Manage integrations",
  },
  {
    title: "ProfitPilot AI operator and automations",
    status: "Approval-gated inventory and Meta pause actions",
    detail: "Combines Shopify profit alerts, inventory risks and Meta campaign performance into review recommendations. Eligible low-return Meta campaigns can be queued for a human-approved pause; approved pauses execute only with enabled permission and ads_management access. Inventory adjustments remain approval-gated. Gemini analysis requires a configured API key.",
    href: "/app/autopilot",
    action: "Open AI operator",
  },
  {
    title: "Multi-store and business intelligence",
    status: "Multi-store analytics available",
    detail: "Link multiple Shopify stores to a merchant account and review individual stores or consolidated currency-separated performance, alongside customer cohorts and P&L reports.",
    href: "/app/customers",
    action: "Open customer intelligence",
  },
];

export default function GrowthIntelligence() {
  return (
    <s-page heading="Growth Intelligence">
      <s-section>
        <s-banner tone="info" heading="One place for smarter Shopify decisions">
          Explore attribution, advertising performance, analytics workspaces, integrations and AI-assisted business decisions. Shopify is the only commerce platform in this workspace; advertising networks are optional data integrations.
        </s-banner>
      </s-section>
      <s-grid gridTemplateColumns="repeat(2, minmax(0, 1fr))" gap="base">
        {features.map((feature) => (
          <s-grid-item key={feature.title}>
            <s-section heading={feature.title}>
              <s-badge tone={feature.status.startsWith("Established") || feature.status.startsWith("Shopify connected") ? "success" : "warning"}>{feature.status}</s-badge>
              <s-paragraph>{feature.detail}</s-paragraph>
              <s-button href={feature.href}>{feature.action}</s-button>
            </s-section>
          </s-grid-item>
        ))}
      </s-grid>
      <s-section slot="aside" heading="What still needs setup">
        <s-paragraph>Connect advertising accounts to import real spend and performance data. Install the storefront pixel and collect consented events for multi-touch journeys and path analysis. Configure the Gemini API key to enable live AI answers.</s-paragraph>
        <s-paragraph>Multi-store reporting, fully editable dashboard widgets and automatic execution of external AI actions require further development. No unavailable integration is represented as connected.</s-paragraph>
        <s-link href="/app/insights">Open AI Profit Manager</s-link>
        <s-link href="/app/reports">Open Profit &amp; Loss reports</s-link>
        <s-link href="/app/forecast">Open forecasting and alerts</s-link>
        <s-link href="/app/scheduled-reports">Schedule executive emails</s-link>
        <s-link href="/app/marketing">Open Marketing Analytics</s-link>
        <s-link href="/app/operations">Open supplier and payout operations</s-link>
        <s-link href="/app/integrations">Open carrier and financial integrations</s-link>
        <s-link href="/app/shipping">Open shipping cost management</s-link>
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (args) => boundary.headers(args);
