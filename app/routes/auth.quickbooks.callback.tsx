import type { LoaderFunctionArgs } from "react-router";
import { redirect } from "react-router";
import { createHmac, timingSafeEqual } from "node:crypto";
import prisma from "../db.server";
import { encryptIntegrationSecret } from "../lib/external-integrations.server";

export async function loader({ request }: LoaderFunctionArgs) {
  const url = new URL(request.url);
  const state = url.searchParams.get("state") || "";
  const code = url.searchParams.get("code") || "";
  const realmId = url.searchParams.get("realmId") || "";
  const oauthError = url.searchParams.get("error");
  const finish = (shop: string, message: string, host = "") => redirect(`/app/integrations?shop=${encodeURIComponent(shop)}${host ? `&host=${encodeURIComponent(host)}` : ""}&quickbooksMessage=${encodeURIComponent(message)}`);
  if (!state || !process.env.APP_ENCRYPTION_KEY) throw new Response("Invalid QuickBooks authorization state.", { status: 400 });
  const split = state.lastIndexOf(".");
  if (split < 1) throw new Response("Invalid QuickBooks authorization state.", { status: 400 });
  const payload = state.slice(0, split); const supplied = state.slice(split + 1);
  const expected = createHmac("sha256", process.env.APP_ENCRYPTION_KEY).update(payload).digest("hex");
  const a = Buffer.from(supplied, "hex"); const b = Buffer.from(expected, "hex");
  if (a.length !== b.length || !timingSafeEqual(a, b)) throw new Response("QuickBooks authorization state signature is invalid.", { status: 400 });
  let decoded: any;
  try { decoded = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")); } catch { throw new Response("QuickBooks authorization state is invalid.", { status: 400 }); }
  const shop = String(decoded.shop || "");
  if (!shop || !shop.endsWith(".myshopify.com") || Date.now() - Number(decoded.createdAt || 0) > 10 * 60 * 1000 || Date.now() < Number(decoded.createdAt || 0)) throw new Response("QuickBooks authorization request expired. Start again from ProfitPilot.", { status: 400 });
  const integration = await prisma.externalIntegration.findUnique({ where: { shop_provider: { shop, provider: "quickbooks" } } });
  const config: any = integration?.config || {};
  if (!integration || integration.status !== "pending" || config.oauthState !== state) throw new Response("QuickBooks authorization state was already used or has expired. Start again from ProfitPilot.", { status: 400 });
  if (oauthError) return finish(shop, "QuickBooks authorization was cancelled.", String(decoded.host || ""));
  if (!code || !realmId) return finish(shop, "QuickBooks did not return an authorization code and company ID.", String(decoded.host || ""));
  const clientId = process.env.QUICKBOOKS_CLIENT_ID; const clientSecret = process.env.QUICKBOOKS_CLIENT_SECRET;
  if (!clientId || !clientSecret || !config.redirectUri) return finish(shop, "QuickBooks app credentials or callback URL are missing.", String(decoded.host || ""));
  const basic = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");
  const response = await fetch("https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer", { method: "POST", headers: { Authorization: `Basic ${basic}`, "content-type": "application/x-www-form-urlencoded", Accept: "application/json" }, body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: config.redirectUri }) });
  const token: any = await response.json();
  if (!response.ok || !token.access_token || !token.refresh_token) {
    await prisma.externalIntegration.update({ where: { id: integration.id }, data: { status: "error", lastError: String(token.error_description || token.error || "QuickBooks token exchange failed.").slice(0, 500) } });
    return finish(shop, "QuickBooks token exchange failed. Check the Intuit callback URL and app credentials.", String(decoded.host || ""));
  }
  const tokenData = { access_token: token.access_token, refresh_token: token.refresh_token, expires_at: Date.now() + Number(token.expires_in || 3600) * 1000, realmId };
  await prisma.externalIntegration.update({ where: { id: integration.id }, data: { encryptedSecret: encryptIntegrationSecret(JSON.stringify(tokenData)), status: "connected", config: { realmId }, lastError: null, lastSyncedAt: null } });
  return finish(shop, "QuickBooks Online company authorized. Run Sync QuickBooks Profit & Loss to import the latest report.", String(decoded.host || ""));
}
