import type { LoaderFunctionArgs } from "react-router";
import { redirect } from "react-router";
import prisma from "../db.server";
import { encryptToken, providerConfig } from "../lib/ad-platforms.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const url = new URL(request.url);
  const state = url.searchParams.get("state") || "";
  const oauth = await prisma.oAuthState.findUnique({ where: { state } });
  if (!oauth || oauth.provider !== "meta" || oauth.expiresAt < new Date()) {
    throw new Response("Meta authorization state is invalid or expired.", { status: 400 });
  }
  await prisma.oAuthState.delete({ where: { id: oauth.id } });
  if (url.searchParams.get("error")) throw new Response("Meta authorization was denied.", { status: 400 });
  const code = url.searchParams.get("code");
  if (!code) throw new Response("Meta authorization code is missing.", { status: 400 });

  const config = providerConfig("meta");
  const callbackUrl = new URL("/auth/ads/meta/callback", process.env.SHOPIFY_APP_URL || url.origin).toString();
  const tokenResponse = await fetch(`https://graph.facebook.com/${process.env.META_GRAPH_VERSION || "v27.0"}/oauth/access_token?${new URLSearchParams({
    client_id: config.clientId, client_secret: config.clientSecret, redirect_uri: callbackUrl, code
  })}`);
  const tokenData: any = await tokenResponse.json();
  if (!tokenResponse.ok || !tokenData.access_token) throw new Response("Meta token exchange failed.", { status: 502 });

  let accessToken = String(tokenData.access_token);
  let expiresIn = Number(tokenData.expires_in || 0);
  // Exchange the short-lived login token for Meta's longer-lived user token.
  const extendedResponse = await fetch(`https://graph.facebook.com/${process.env.META_GRAPH_VERSION || "v27.0"}/oauth/access_token?${new URLSearchParams({
    grant_type: "fb_exchange_token", client_id: config.clientId, client_secret: config.clientSecret, fb_exchange_token: accessToken
  })}`);
  const extendedData: any = await extendedResponse.json();
  if (extendedResponse.ok && extendedData.access_token) {
    accessToken = String(extendedData.access_token);
    expiresIn = Number(extendedData.expires_in || expiresIn);
  }
  const encryptedToken = encryptToken(accessToken);
  const version = process.env.META_GRAPH_VERSION || "v27.0";
  let grantedScopes = String(tokenData.scope || "ads_read").split(/[ ,]+/).filter(Boolean);
  try {
    const permissionsResponse = await fetch(`https://graph.facebook.com/${version}/me/permissions?${new URLSearchParams({ access_token: accessToken })}`);
    const permissionsBody: any = await permissionsResponse.json();
    if (permissionsResponse.ok && Array.isArray(permissionsBody.data)) {
      grantedScopes = permissionsBody.data.filter((permission: any) => permission.status === "granted").map((permission: any) => String(permission.permission));
    }
  } catch { /* Keep only the scopes explicitly returned by OAuth if permission lookup is unavailable. */ }
  let next: string | null = `https://graph.facebook.com/${version}/me/adaccounts?${new URLSearchParams({
    fields: "id,name,currency,account_status", limit: "100", access_token: accessToken
  })}`;
  const accounts: any[] = [];
  while (next) {
    const response = await fetch(next);
    const body: any = await response.json();
    if (!response.ok || body.error) throw new Response(body.error?.message || "Could not retrieve Meta ad accounts. Check ads_read access.", { status: 502 });
    accounts.push(...(body.data || []));
    next = body.paging?.next || null;
  }

  // Remove the old placeholder connection created by earlier versions.
  await prisma.adPlatformConnection.deleteMany({ where: { shop: oauth.shop, provider: "meta", externalAccountId: "default" } });
  for (const account of accounts) {
    const accountId = String(account.id);
    await prisma.adPlatformConnection.upsert({
      where: { shop_provider_externalAccountId: { shop: oauth.shop, provider: "meta", externalAccountId: accountId } },
      create: {
        shop: oauth.shop, provider: "meta", externalAccountId: accountId,
        accountName: String(account.name || accountId),
        accessTokenEncrypted: encryptedToken, tokenExpiresAt: expiresIn ? new Date(Date.now() + expiresIn * 1000) : null,
        scopes: grantedScopes.join(","), status: "connected"
      },
      update: {
        accountName: String(account.name || accountId), accessTokenEncrypted: encryptedToken,
        tokenExpiresAt: expiresIn ? new Date(Date.now() + expiresIn * 1000) : null,
        scopes: tokenData.scope || "ads_read", status: "connected", lastError: null
      }
    });
  }
  if (accounts.length === 0) {
    throw new Response("Meta connected, but no ad accounts were returned. Confirm that the Facebook user has access to an ad account and try again.", { status: 400 });
  }
  return redirect(`/app/ads?shop=${encodeURIComponent(oauth.shop)}&metaConnected=1`);
};
