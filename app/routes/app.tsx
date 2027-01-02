import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Outlet, useLoaderData, useRouteError } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { AppProvider } from "@shopify/shopify-app-react-router/react";
import { authenticate } from "../shopify.server";
import { requireActiveCustomer } from "../lib/customer-auth.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { user, subscription } = await requireActiveCustomer(request);
  if (!user) {
    const url = new URL(request.url);
    return Response.redirect(new URL(`/account/login?returnTo=${encodeURIComponent(url.pathname + url.search)}`, url), 302);
  }
  if (!subscription) return Response.redirect(new URL("/billing", request.url), 302);

  const url = new URL(request.url);
  // A dashboard link opened outside the Shopify embedded session must first
  // complete the merchant's account and Shopify authorization flow.
  if (!url.searchParams.get("shop")) {
    return Response.redirect(new URL("/account/shopify", request.url), 302);
  }

  await authenticate.admin(request);
  // eslint-disable-next-line no-undef
  return { apiKey: process.env.SHOPIFY_API_KEY || "" };
};

export default function App() {
  const { apiKey } = useLoaderData<typeof loader>();
  return (
    <AppProvider apiKey={apiKey}>
      <s-app-nav>
        <s-link href="/app">Profit dashboard</s-link>
        <s-link href="/app/stores">Multi-store accounts</s-link>
        <s-link href="/app/multi-store">Consolidated analytics</s-link>
        <s-link href="/app/growth">Growth Intelligence</s-link>
        <s-link href="/app/profit-lab">Profit growth lab</s-link>
        <s-link href="/app/products">Product profitability</s-link>
        <s-link href="/app/profit-orders">Order-level profitability</s-link>
        <s-link href="/app/inventory">Inventory intelligence</s-link>
        <s-link href="/app/operations">Suppliers & payouts</s-link>
        <s-link href="/app/operations-intelligence">Operations &amp; financial control</s-link>
        <s-link href="/app/shipping">Shipping cost management</s-link>
        <s-link href="/app/fulfillment-profitability">Fulfillment profitability</s-link>
        <s-link href="/app/integrations">Carrier &amp; financial integrations</s-link>
        <s-link href="/app/expenses">Expense manager</s-link>
        <s-link href="/app/insights">AI profit manager</s-link>
        <s-link href="/app/forecast">Forecasting &amp; growth alerts</s-link>
        <s-link href="/app/reports">Profit & loss reports</s-link>
        <s-link href="/app/scheduled-reports">Scheduled executive emails</s-link>
        <s-link href="/app/autopilot">Autopilot</s-link>
        <s-link href="/app/customers">Customer intelligence</s-link>
        <s-link href="/app/customer-risk">Customer risk &amp; returns</s-link>
        <s-link href="/app/marketing">Marketing analytics</s-link>
        <s-link href="/app/attribution">Marketing attribution</s-link>
        <s-link href="/app/attribution-demo">Attribution demo mode</s-link>
        <s-link href="/app/measurement">MMM &amp; incrementality lab</s-link>
        <s-link href="/app/ads">Ad platform connections</s-link>
        <s-link href="/app/workbench">Advanced analytics workbench</s-link>
        <s-link href="/app/pixel">Storefront tracking</s-link>
        <s-link href="/app/privacy">Privacy & data exports</s-link>
      </s-app-nav>
      <Outlet />
    </AppProvider>
  );
}

export function ErrorBoundary() {
  return boundary.error(useRouteError());
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
