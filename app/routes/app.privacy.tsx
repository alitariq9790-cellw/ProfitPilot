import { useLoaderData, type LoaderFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import db from "../db.server";
export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const requests = await db.privacyDataRequest.findMany({ where: { shop: session.shop, expiresAt: { gt: new Date() } }, orderBy: { createdAt: "desc" }, take: 50, select: { id: true, createdAt: true, expiresAt: true } });
  return { requests };
};
export default function PrivacyRequests() {
  // Data is loaded per authenticated merchant and exports are scoped by shop in the loader.
  const { requests } = useLoaderData<typeof loader>();
  return <s-page heading="Privacy & customer data exports"><s-section><s-paragraph>Customer data request webhooks generate a time-limited export of order-linked cost snapshots and attribution events. Exports are available for 30 days. The app does not store customer names, email addresses, phone numbers or postal addresses.</s-paragraph>{requests.length ? requests.map((r) => <s-box key={r.id} padding="base" border="base" borderRadius="base"><s-text>Created: {new Date(r.createdAt).toLocaleString()}</s-text><s-text>Expires: {new Date(r.expiresAt).toLocaleString()}</s-text><s-link href={`/app/privacy/download/${encodeURIComponent(r.id)}`}>Download JSON export</s-link></s-box>) : <s-text>No customer data exports have been requested.</s-text>}</s-section></s-page>;
}
