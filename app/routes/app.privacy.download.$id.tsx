import type { LoaderFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import db from "../db.server";
export const loader = async ({ request, params }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  if (!params.id) throw new Response("Export not found", { status: 404 });
  const report = await db.privacyDataRequest.findFirst({ where: { id: params.id, shop: session.shop, expiresAt: { gt: new Date() } } });
  if (!report) throw new Response("Export not found or expired", { status: 404 });
  return new Response(report.reportJson, { headers: { "Content-Type": "application/json; charset=utf-8", "Content-Disposition": `attachment; filename=customer-data-export-${report.id}.json`, "Cache-Control": "no-store" } });
};
