import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Form, useActionData, useLoaderData } from "react-router";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import prisma from "../db.server";
import { randomBytes } from "node:crypto";

const CREATE_PIXEL = `#graphql
  mutation CreateAttributionPixel($settings: JSON!) {
    webPixelCreate(webPixel: { settings: $settings }) {
      userErrors { field message }
      webPixel { id }
    }
  }
`;
export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const config = await prisma.attributionPixelConfig.findUnique({ where: { shop: session.shop } });
  const endpoint = `${process.env.SHOPIFY_APP_URL?.replace(/\/$/, "") || new URL(request.url).origin}/api/attribution-events`;
  const count = await prisma.attributionTouchpoint.count({ where: { shop: session.shop } });
  return { config, endpoint, count };
};
export const action = async ({ request }: ActionFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const existing = await prisma.attributionPixelConfig.findUnique({ where: { shop: session.shop } });
  if (existing?.pixelId) return { ok: true, message: "The attribution pixel is already installed." };
  const token = existing?.publicToken || randomBytes(32).toString("hex");
  const endpoint = `${process.env.SHOPIFY_APP_URL?.replace(/\/$/, "") || new URL(request.url).origin}/api/attribution-events`;
  const response = await admin.graphql(CREATE_PIXEL, { variables: { settings: JSON.stringify({ endpoint, token }) } });
  const body: any = await response.json();
  const result = body.data?.webPixelCreate;
  if (body.errors?.length || result?.userErrors?.length || !result?.webPixel?.id) {
    const errors = [...(body.errors || []), ...(result?.userErrors || [])].map((e: any) => e.message).join("; ");
    return { ok: false, message: errors || "Shopify did not return a web pixel ID. Check the app's pixel scopes and extension deployment." };
  }
  await prisma.attributionPixelConfig.upsert({
    where: { shop: session.shop },
    create: { shop: session.shop, pixelId: result.webPixel.id, publicToken: token, status: "active" },
    update: { pixelId: result.webPixel.id, publicToken: token, status: "active" },
  });
  return { ok: true, message: "Attribution pixel created. Confirm/activate it in Shopify Customer events if Shopify prompts you." };
};
export default function AttributionPixelSettings() {
  const { config, endpoint, count } = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  return <s-page heading="Storefront attribution tracking">
    <s-section>
      <s-paragraph>The Shopify Web Pixel extension records consent-governed storefront events and campaign parameters. Deploy the extension with a Shopify app version before installing it on a store. It links a visitor's recorded touchpoints to an order when Shopify emits checkout_completed with an order ID. The dashboard then calculates first-touch, last-touch and equal-weight linear attribution. It does not use customer email or phone.</s-paragraph>
      {result && <s-banner tone={result.ok ? "success" : "critical"}>{result.message}</s-banner>}
      <s-banner tone={config?.status === "active" ? "success" : "warning"} heading={config?.status === "active" ? "Pixel created" : "Pixel not installed"}>
        {config?.status === "active" ? `Pixel ID: ${config.pixelId}` : "Install the pixel to begin collecting new customer journeys. Historical journeys cannot be reconstructed."}
      </s-banner>
      {!config?.pixelId && <Form method="post"><s-button variant="primary" type="submit">Install attribution pixel</s-button></Form>}
    </s-section>
    <s-grid gridTemplateColumns="repeat(2, minmax(0, 1fr))" gap="base">
      <s-grid-item><s-section heading="Events captured"><s-heading>{count.toLocaleString()}</s-heading><s-text>All-time stored touchpoints for this store</s-text></s-section></s-grid-item>
      <s-grid-item><s-section heading="Collection endpoint"><s-text>{endpoint}</s-text></s-section></s-grid-item>
    </s-grid>
    <s-section slot="aside" heading="Before using the report">
      <s-paragraph>1. Deploy a Shopify app version containing the ProfitPilot Attribution web pixel extension.</s-paragraph><s-paragraph>2. Grant the app the write_pixels and read_customer_events scopes and reauthorize if prompted.</s-paragraph><s-paragraph>3. Confirm the pixel in Shopify Customer events and verify analytics/marketing consent behavior.</s-paragraph><s-paragraph>4. Use UTMs consistently across paid campaigns. Multi-touch data begins only after installation and consent.</s-paragraph>
      <s-paragraph>Shopify controls when the pixel runs based on customer privacy consent. Browser restrictions, ad blockers, cross-device visits and checkout event delivery can still cause missing touchpoints.</s-paragraph>
    </s-section>
  </s-page>;
}
export const headers: HeadersFunction = (args) => boundary.headers(args);
