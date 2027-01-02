import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { getProfitSnapshot } from "../lib/profit.server";
export const loader = async ({ request }: LoaderFunctionArgs) => { const { admin, session } = await authenticate.admin(request); return getProfitSnapshot(admin, session.shop); };
export default function ProfitManager() {
  const data = useLoaderData<typeof loader>();
  return <s-page heading="Profit insights">
    <s-section><s-banner tone="info" heading="Automated insights preview">These recommendations are currently generated from transparent rules, not a connected generative AI model. AI-powered chat and custom recommendations can be added after a provider is configured.</s-banner></s-section>
    <s-section heading="Recommendations">
      {data.insights.map((insight: string, index: number) => <s-section key={index}><s-text>{insight}</s-text></s-section>)}
    </s-section>
    <s-section heading="Advertising performance"><s-heading>{new Intl.NumberFormat("en-US", { style: "currency", currency: data.currency, maximumFractionDigits: 2 }).format(data.adSpend)}</s-heading><s-paragraph>Advertising costs recorded in Expenses. Campaign-level ROAS and profit attribution require a Meta Ads or Google Ads connection; these are not connected yet.</s-paragraph></s-section>
    <s-section heading="What the manager can currently assess"><s-unordered-list><s-list-item>Missing product cost data that can overstate profit.</s-list-item><s-list-item>Recorded advertising spend as a share of revenue.</s-list-item><s-list-item>Products with negative gross profit when their costs are known.</s-list-item><s-list-item>Whether recorded expenses exceed revenue in the selected period.</s-list-item></s-unordered-list></s-section>
  </s-page>;
}
export const headers: HeadersFunction = (args) => boundary.headers(args);
