import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Form, redirect, useActionData, useLoaderData, useSubmit } from "react-router";
import { useEffect } from "react";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import prisma from "../db.server";
import { decryptIntegrationSecret, encryptIntegrationSecret, plaidBaseUrl } from "../lib/external-integrations.server";
import { normalizeQuickBooksAccount, summarizeQuickBooksAccounts } from "../lib/quickbooks-financials.server";
import { normalizeShippingRates, validateShippingPurchase, selectShippingRate, resolveShopifyFulfillmentOrder, validateShopifyFulfillmentResponse, shippingExpenseReference, validateShippingRefund, shippingRefundExpenseReference, classifyShippingException } from "../lib/shipping.server";

const PROVIDERS = ["shippo", "easypost", "stripe"] as const;
type Provider = typeof PROVIDERS[number];
const clean = (v: FormDataEntryValue | null, max = 240) => String(v ?? "").trim().slice(0, max);
const plaidHeaders = () => {
  if (!process.env.PLAID_CLIENT_ID || !process.env.PLAID_SECRET) throw new Error("Set PLAID_CLIENT_ID and PLAID_SECRET in Vercel Preview environment variables first.");
  return { "content-type": "application/json", "PLAID-CLIENT-ID": process.env.PLAID_CLIENT_ID, "PLAID-SECRET": process.env.PLAID_SECRET };
};
async function plaidPost(path: string, body: Record<string, unknown>) {
  const response = await fetch(plaidBaseUrl() + path, { method: "POST", headers: plaidHeaders(), body: JSON.stringify(body) });
  const json: any = await response.json();
  if (!response.ok || json.error_code) throw new Error(json.error_message || json.display_message || `Plaid request failed (${response.status}).`);
  return json;
}

async function fetchQuickBooksAccounts(base: string, realmId: string, headers: Record<string, string>) {
  const accounts: any[] = [];
  const pageSize = 1000;
  const maxPages = 5;
  let pagesFetched = 0;
  for (let page = 0; page < maxPages; page++) {
    const startPosition = page * pageSize + 1;
    const query = `select * from Account startposition ${startPosition} maxresults ${pageSize}`;
    const url = base + "/v3/company/" + encodeURIComponent(realmId) + "/query?query=" + encodeURIComponent(query) + "&minorversion=75";
    const response = await fetch(url, { headers, signal: AbortSignal.timeout(20_000) });
    const body: any = await response.json().catch(() => ({}));
    if (!response.ok || body.Fault) {
      if (page === 0) throw new Error(body.Fault?.Error?.[0]?.Message || "QuickBooks Chart of Accounts could not be loaded.");
      return { accounts, pagesFetched, truncated: true };
    }
    const rows = Array.isArray(body.QueryResponse?.Account) ? body.QueryResponse.Account : [];
    accounts.push(...rows);
    pagesFetched++;
    if (rows.length < pageSize) return { accounts, pagesFetched, truncated: false };
  }
  return { accounts, pagesFetched, truncated: accounts.length === pageSize * maxPages };
}

function parseShippingAddress(form: FormData, prefix: "from" | "to") {
  const value = (key: string, max = 160) => clean(form.get(prefix + key), max);
  const address = {
    name: value("Name", 120), street1: value("Street1", 200), street2: value("Street2", 200),
    city: value("City", 100), state: value("State", 100), zip: value("Zip", 30),
    country: value("Country", 2).toUpperCase(), phone: value("Phone", 40), email: value("Email", 160),
  };
  if (!address.name || !address.street1 || !address.city || !address.zip || !/^[A-Z]{2}$/.test(address.country)) {
    throw new Error(`Enter the ${prefix === "from" ? "sender" : "recipient"} name, street, city, postal code and 2-letter country code.`);
  }
  return Object.fromEntries(Object.entries(address).filter(([, v]) => Boolean(v)));
}
function parseShippingParcel(form: FormData) {
  const number = (key: string) => Number(form.get(key));
  const parcel = { length: number("length"), width: number("width"), height: number("height"), weight: number("weight") };
  if (Object.values(parcel).some((v) => !Number.isFinite(v) || v <= 0 || v > 100000)) throw new Error("Enter positive package dimensions and weight.");
  return parcel;
}

async function shippingProviderRequest(provider: string, secret: string, path: string, body?: unknown) {
  const headers: Record<string, string> = provider === "shippo"
    ? { Authorization: `ShippoToken ${secret}`, "content-type": "application/json", "Shippo-API-Version": "2018-02-08" }
    : { Authorization: "Basic " + Buffer.from(secret + ":").toString("base64"), "content-type": "application/json" };
  const response = await fetch((provider === "shippo" ? "https://api.goshippo.com" : "https://api.easypost.com/v2") + path, {
    method: body === undefined ? "GET" : "POST", headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(25_000),
  });
  const json: any = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(json?.detail || json?.message || json?.error?.message || json?.error || `${provider} API request failed (${response.status}).`);
  return json;
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const [integrations, tracking, settlements, adConnections, shipments] = await Promise.all([
    prisma.externalIntegration.findMany({ where: { shop: session.shop }, select: { provider: true, status: true, lastSyncedAt: true, lastError: true, updatedAt: true } }),
    prisma.carrierTracking.findMany({ where: { shop: session.shop }, orderBy: { updatedAt: "desc" }, take: 30 }),
    prisma.settlementRecord.findMany({ where: { shop: session.shop, channel: { in: ["Stripe", "Plaid bank feed"] } }, orderBy: { settlementDate: "desc" }, take: 30 }),
    prisma.adPlatformConnection.findMany({ where: { shop: session.shop }, select: { provider: true, status: true, accountName: true, lastSyncedAt: true } }),
    prisma.shippingShipment.findMany({ where: { shop: session.shop }, orderBy: { createdAt: "desc" }, take: 20 }),
  ]);
  const quickbooksConfig = integrations.some((x) => x.provider === "quickbooks") ? await prisma.externalIntegration.findUnique({ where: { shop_provider: { shop: session.shop, provider: "quickbooks" } }, select: { config: true } }) : null;
  return { integrations, tracking, settlements, adConnections, shipments, quickbooksConfig: quickbooksConfig?.config || null, quickbooksConfigured: Boolean(process.env.QUICKBOOKS_CLIENT_ID && process.env.QUICKBOOKS_CLIENT_SECRET), quickbooksCallbackUrl: process.env.QUICKBOOKS_REDIRECT_URI || `${new URL(request.url).origin}/auth/quickbooks/callback`, quickbooksMessage: new URL(request.url).searchParams.get("quickbooksMessage"), plaidConfigured: Boolean(process.env.PLAID_CLIENT_ID && process.env.PLAID_SECRET) };
};
export const action = async ({ request }: ActionFunctionArgs) => {
  const { session, admin } = await authenticate.admin(request); const shop = session.shop; const form = await request.formData(); const intent = clean(form.get("intent"), 40);
  try {
    if (intent === "shipping-fulfill") {
      const shipmentId = clean(form.get("shipmentId"), 100);
      const shipment = await prisma.shippingShipment.findFirst({ where: { id: shipmentId, shop } });
      if (!shipment || shipment.status !== "purchased" || !shipment.orderId || !shipment.trackingCode) throw new Error("This purchased label is not linked to a Shopify order with a tracking number.");
      if (shipment.fulfillmentStatus === "fulfilled" || shipment.fulfillmentStatus === "processing" || shipment.fulfillmentStatus === "unknown") throw new Error("This shipment has already been submitted for Shopify fulfillment or needs reconciliation.");
      const claimed = await prisma.shippingShipment.updateMany({ where: { id: shipment.id, shop, status: "purchased", fulfillmentStatus: { in: ["not_requested", "failed"] } }, data: { fulfillmentStatus: "processing" } });
      if (claimed.count !== 1) throw new Error("A Shopify fulfillment update is already in progress.");
      try {
        const orderResponse = await admin.graphql("#graphql query ShippingFulfillmentOrders($id: ID!) { order(id: $id) { fulfillmentOrders(first: 50) { nodes { id status requestStatus assignedLocation { location { id } } } } } }", { variables: { id: shipment.orderId } });
        const orderBody: any = await orderResponse.json();
        const orderErrors = orderBody.errors || [];
        if (orderErrors.length) throw new Error(orderErrors.map((e: any) => e.message).join("; "));
        const nodes = orderBody.data?.order?.fulfillmentOrders?.nodes || [];
        const fulfillmentOrderId = resolveShopifyFulfillmentOrder(nodes);
        const lineItemsByFulfillmentOrder = [{ fulfillmentOrderId }];
        const mutation = await admin.graphql("#graphql mutation CreateShippingFulfillment($fulfillment: FulfillmentInput!) { fulfillmentCreate(fulfillment: $fulfillment) { fulfillment { id status } userErrors { field message } } }", { variables: { fulfillment: { lineItemsByFulfillmentOrder, trackingInfo: { company: shipment.carrier || shipment.provider, number: shipment.trackingCode, ...(shipment.trackingUrl ? { url: shipment.trackingUrl } : {}) }, notifyCustomer: String(form.get("notifyCustomer") || "") === "true" } } });
        const mutationBody: any = await mutation.json();
        const shopifyFulfillmentId = validateShopifyFulfillmentResponse(mutationBody);
        await prisma.shippingShipment.update({ where: { id: shipment.id }, data: { fulfillmentStatus: "fulfilled", shopifyFulfillmentId, fulfilledAt: new Date() } });
        return { ok: true, message: `Shopify fulfillment created for ${shipment.orderName || "the linked order"} with tracking ${shipment.trackingCode}.` };
      } catch (error) {
        const message = error instanceof Error ? error.message : "Unknown Shopify fulfillment error.";
        await prisma.shippingShipment.update({ where: { id: shipment.id }, data: { fulfillmentStatus: /timeout|timed out|fetch failed|network|\\b5\\d\\d\\b/i.test(message) ? "unknown" : "failed" } });
        throw error;
      }
    }
    if (intent === "shipping-rates") {
      const provider = clean(form.get("provider"), 20);
      if (!["shippo", "easypost"].includes(provider)) throw new Error("Choose Shippo or EasyPost.");
      const integration = await prisma.externalIntegration.findFirst({ where: { shop, provider, status: "connected" } });
      if (!integration) throw new Error(`Connect and test ${provider} before requesting rates.`);
      const fromAddress = parseShippingAddress(form, "from");
      const toAddress = parseShippingAddress(form, "to");
      const parcel = parseShippingParcel(form);
      const orderName = clean(form.get("orderName"), 80);
      let orderId: string | null = null;
      if (orderName) {
        const escaped = orderName.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
        const orderResponse = await admin.graphql("#graphql query ShippingOrderLookup($query: String!) { orders(first: 10, query: $query) { edges { node { id name } } } }", { variables: { query: `name:"${escaped}"` } });
        const orderBody = await orderResponse.json();
        const matches = (orderBody.data?.orders?.edges || []).map((edge: any) => edge.node).filter((order: any) => order.name === orderName);
        if (matches.length !== 1) throw new Error(matches.length ? "Order name is ambiguous; use an exact unique Shopify order name." : "Shopify order not found. Leave the order name blank to quote without linking.");
        orderId = String(matches[0].id);
      }
      const secret = decryptIntegrationSecret(integration.encryptedSecret);
      const payload = provider === "shippo"
        ? { address_from: fromAddress, address_to: toAddress, parcels: [{ length: String(parcel.length), width: String(parcel.width), height: String(parcel.height), distance_unit: "in", weight: String(parcel.weight), mass_unit: "oz" }], async: false }
        : { shipment: { from_address: fromAddress, to_address: toAddress, parcel: { length: String(parcel.length), width: String(parcel.width), height: String(parcel.height), weight: String(parcel.weight) } } };
      const body = await shippingProviderRequest(provider, secret, provider === "shippo" ? "/shipments/" : "/shipments", payload);
      const rates = normalizeShippingRates(provider, body);
      if (!rates.length) throw new Error("The carrier returned no usable rates. Check the addresses, parcel and connected carrier accounts.");
      const providerShipmentId = String(body.object_id || body.id || "");
      if (!providerShipmentId) throw new Error("The carrier did not return a shipment reference; no quote was saved.");
      const record = await prisma.shippingShipment.create({ data: { shop, provider, providerShipmentId, status: "quoted", fromAddress, toAddress, parcel, rates, orderId, orderName: orderName || null } });
      return { ok: true, message: `Retrieved ${rates.length} shipping rates. Select a service below to purchase a label.`, shippingQuoteId: record.id };
    }
    if (intent === "shipping-cancel") {
      const shipmentId = clean(form.get("shipmentId"), 100);
      const cancelled = await prisma.shippingShipment.updateMany({
        where: { id: shipmentId, shop, status: "quoted" },
        data: { status: "cancelled", cancelledAt: new Date() },
      });
      if (cancelled.count !== 1) throw new Error("Only an unused quote can be cancelled here. Purchased labels must be voided with the carrier.");
      return { ok: true, message: "Unused shipping quote cancelled. No carrier label was purchased." };
    }
    if (intent === "shipping-void") {
      const shipmentId = clean(form.get("shipmentId"), 100);
      const shipment = await prisma.shippingShipment.findFirst({ where: { id: shipmentId, shop } });
      if (!shipment || shipment.status !== "purchased" || !shipment.providerPurchaseId) {
        throw new Error("Only a confirmed purchased label can be voided. Uncertain or already-refunded purchases require carrier-dashboard reconciliation.");
      }
      const claimed = await prisma.shippingShipment.updateMany({
        where: { id: shipment.id, shop, status: "purchased", refundStatus: null },
        data: { status: "voiding" },
      });
      if (claimed.count !== 1) throw new Error("This label is already being voided or has a refund request in progress.");
      const integration = await prisma.externalIntegration.findFirst({ where: { shop, provider: shipment.provider, status: "connected" } });
      if (!integration) { await prisma.shippingShipment.update({ where: { id: shipment.id }, data: { status: "purchased" } }); throw new Error(`Reconnect ${shipment.provider} before voiding this label.`); }
      let refund: ReturnType<typeof validateShippingRefund>;
      try {
        const secret = decryptIntegrationSecret(integration.encryptedSecret);
        const result = shipment.provider === "shippo"
          ? await shippingProviderRequest("shippo", secret, "/refunds/", { transaction: shipment.providerPurchaseId })
          : await shippingProviderRequest("easypost", secret, `/shipments/${encodeURIComponent(shipment.providerShipmentId)}/refund`, {});
        refund = validateShippingRefund(shipment.provider, result);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Unknown carrier refund error.";
        await prisma.shippingShipment.update({ where: { id: shipment.id }, data: { status: /timeout|timed out|fetch failed|network|\\b5\\d\\d\\b/i.test(message) ? "void_unknown" : "purchased", lastException: message.slice(0, 500) } });
        throw error;
      }
      await prisma.$transaction(async (db) => {
        await db.shippingShipment.update({ where: { id: shipment.id }, data: {
          status: refund.completed ? "voided" : "refund_pending",
          refundId: refund.id || null, refundStatus: refund.status,
          ...(refund.completed ? { refundedAt: new Date() } : {}),
          lastException: null,
        } });
        if (refund.completed && shipment.amount !== null) {
          const externalRef = shippingRefundExpenseReference(shipment.provider, shipment.providerPurchaseId!);
          await db.expense.upsert({
            where: { shop_externalRef: { shop, externalRef } },
            create: { shop, description: `Shipping label refund · ${shipment.carrier || shipment.provider}`, category: "Shipping refund", amount: -Math.abs(shipment.amount), incurredAt: new Date(), orderId: shipment.orderId, orderName: shipment.orderName, trackingCode: shipment.trackingCode, currencyCode: shipment.currency, externalRef },
            update: {},
          });
        }
      });
      return { ok: true, message: refund.completed ? "Carrier confirmed the label void. A matching refund credit was recorded once." : "Carrier accepted the refund request. ProfitPilot will not record a refund credit until the carrier confirms completion." };
    }
    if (intent === "shipping-refund-sync") {
      const shipmentId = clean(form.get("shipmentId"), 100);
      const shipment = await prisma.shippingShipment.findFirst({ where: { id: shipmentId, shop, status: "refund_pending", refundId: { not: null } } });
      if (!shipment || !shipment.refundId) throw new Error("No pending carrier refund was found for this shipment.");
      const integration = await prisma.externalIntegration.findFirst({ where: { shop, provider: shipment.provider, status: "connected" } });
      if (!integration) throw new Error(`Reconnect ${shipment.provider} to check refund status.`);
      const secret = decryptIntegrationSecret(integration.encryptedSecret);
      const result = shipment.provider === "shippo"
        ? await shippingProviderRequest("shippo", secret, `/refunds/${encodeURIComponent(shipment.refundId)}`)
        : await shippingProviderRequest("easypost", secret, `/shipments/${encodeURIComponent(shipment.providerShipmentId)}`);
      const rawRefund = shipment.provider === "shippo" ? result : result;
      const status = shipment.provider === "shippo" ? String(rawRefund.status || "").toUpperCase() : String(rawRefund.refund_status || "").toLowerCase();
      if (["ERROR", "rejected", "not_applicable"].includes(status)) {
        await prisma.shippingShipment.update({ where: { id: shipment.id }, data: { status: "refund_rejected", refundStatus: status.toLowerCase(), lastException: `Carrier refund status: ${status}` } });
        return { ok: true, message: `Carrier refund was not approved (${status}). Review the carrier dashboard for details.` };
      }
      const completed = status === "SUCCESS" || status === "refunded";
      if (!completed && !["QUEUED", "submitted"].includes(status)) throw new Error(`Carrier returned an unrecognized refund status: ${status || "missing"}.`);
      await prisma.$transaction(async (db) => {
        await db.shippingShipment.update({ where: { id: shipment.id }, data: {
          status: completed ? "voided" : "refund_pending",
          refundStatus: status.toLowerCase(),
          ...(completed ? { refundedAt: new Date(), lastException: null } : {}),
        } });
        if (completed && shipment.amount !== null && shipment.providerPurchaseId) {
          const externalRef = shippingRefundExpenseReference(shipment.provider, shipment.providerPurchaseId);
          await db.expense.upsert({
            where: { shop_externalRef: { shop, externalRef } },
            create: { shop, description: `Shipping label refund · ${shipment.carrier || shipment.provider}`, category: "Shipping refund", amount: -Math.abs(shipment.amount), incurredAt: new Date(), orderId: shipment.orderId, orderName: shipment.orderName, trackingCode: shipment.trackingCode, currencyCode: shipment.currency, externalRef },
            update: {},
          });
        }
      });
      return { ok: true, message: completed ? "Carrier confirmed the label void. Refund credit reconciled once." : "Carrier refund is still processing; no credit has been counted yet." };
    }
    if (intent === "shipping-buy") {
      const quoteId = clean(form.get("quoteId"), 100);
      const rateId = clean(form.get("rateId"), 160);
      if (!quoteId || !rateId) throw new Error("Select a saved quote and a shipping rate.");
      const quote = await prisma.shippingShipment.findFirst({ where: { id: quoteId, shop } });
      if (!quote || quote.status !== "quoted") throw new Error("This quote is no longer available for purchase. Refresh shipping quotes before retrying.");
      const savedRates = Array.isArray(quote.rates) ? quote.rates as Array<{id:string;carrier:string;service:string;amount:number;currency:string}> : [];
      const selected = selectShippingRate(savedRates, rateId);
      const claimed = await prisma.shippingShipment.updateMany({ where: { id: quote.id, shop, status: "quoted" }, data: { status: "purchasing", selectedRateId: rateId, carrier: selected.carrier, service: selected.service, amount: selected.amount, currency: selected.currency } });
      if (claimed.count !== 1) throw new Error("This label is already being purchased. Refresh before trying again.");
      const integration = await prisma.externalIntegration.findFirst({ where: { shop, provider: quote.provider, status: "connected" } });
      if (!integration) { await prisma.shippingShipment.update({ where: { id: quote.id }, data: { status: "quoted" } }); throw new Error(`Reconnect ${quote.provider} before purchasing.`); }
      const secret = decryptIntegrationSecret(integration.encryptedSecret);
      let result: any;
      try {
        result = quote.provider === "shippo"
          ? await shippingProviderRequest("shippo", secret, "/transactions/", { rate: rateId, label_file_type: "PDF_4x6", async: false, metadata: quote.orderName || quote.id })
          : await shippingProviderRequest("easypost", secret, `/shipments/${encodeURIComponent(quote.providerShipmentId)}/buy`, { rate: { id: rateId } });
      } catch (error) {
        const message = error instanceof Error ? error.message : "Unknown carrier error";
        await prisma.shippingShipment.update({ where: { id: quote.id }, data: { status: /timed out|timeout|fetch failed|network|\\b5\\d\\d\\b/i.test(message) ? "purchase_unknown" : "quoted" } });
        throw error;
      }
      let purchase;
      try {
        purchase = validateShippingPurchase(quote.provider, result);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Carrier purchase could not be confirmed.";
        const unknown = /did not include a confirmed label reference/i.test(message);
        await prisma.shippingShipment.update({ where: { id: quote.id }, data: { status: unknown ? "purchase_unknown" : "quoted" } });
        const carrierErrors = Array.isArray(result.messages) ? result.messages.map((entry: any) => entry.text || entry.message).filter(Boolean).join("; ") : "";
        throw new Error(carrierErrors || message);
      }
      const { tracker, trackingCode, labelUrl, purchasedId, trackingUrl } = purchase;
      await prisma.$transaction(async (db) => {
        await db.shippingShipment.update({ where: { id: quote.id }, data: { status: "purchased", providerPurchaseId: purchasedId, labelUrl, trackingCode: trackingCode || null, trackingUrl: trackingUrl || null, purchasedAt: new Date() } });
        if (trackingCode) await db.carrierTracking.upsert({
          where: { shop_provider_trackingCode: { shop, provider: quote.provider, trackingCode } },
          create: { shop, provider: quote.provider, carrier: selected.carrier, trackingCode, externalId: tracker.id || purchasedId, status: "pre_transit", statusDetail: "Label purchased through ProfitPilot.", rawStatus: result },
          update: { carrier: selected.carrier, externalId: tracker.id || purchasedId, status: "pre_transit", statusDetail: "Label purchased through ProfitPilot.", rawStatus: result, updatedAt: new Date() },
        });
        await db.expense.upsert({
          where: { shop_externalRef: { shop, externalRef: shippingExpenseReference(quote.provider, purchasedId) } },
          create: { shop, description: `Shipping label · ${selected.carrier} ${selected.service}`, category: "Shipping", amount: selected.amount, incurredAt: new Date(), orderId: quote.orderId, orderName: quote.orderName, trackingCode: trackingCode || null, currencyCode: selected.currency, externalRef: `shipping-label:${quote.provider}:${purchasedId}` },
          update: {},
        });
      });
      await prisma.externalIntegration.update({ where: { id: integration.id }, data: { lastSyncedAt: new Date(), lastError: null } });
      return { ok: true, message: `Label purchased from ${selected.carrier} (${selected.service}). The label cost was added to Shipping expenses.`, labelUrl };
    }
    if (intent === "quickbooks-connect") {
      const clientId = process.env.QUICKBOOKS_CLIENT_ID;
      if (!clientId || !process.env.QUICKBOOKS_CLIENT_SECRET || !process.env.APP_ENCRYPTION_KEY) throw new Error("QuickBooks is not configured. Add QUICKBOOKS_CLIENT_ID, QUICKBOOKS_CLIENT_SECRET and APP_ENCRYPTION_KEY to Preview.");
      const url = new URL(request.url); const redirectUri = process.env.QUICKBOOKS_REDIRECT_URI || `${url.origin}/auth/quickbooks/callback`;
      const { randomUUID, createHmac } = await import("node:crypto");
      const statePayload = Buffer.from(JSON.stringify({ shop, nonce: randomUUID(), createdAt: Date.now(), host: url.searchParams.get("host") || "" })).toString("base64url");
      const state = `${statePayload}.${createHmac("sha256", process.env.APP_ENCRYPTION_KEY).update(statePayload).digest("hex")}`;
      await prisma.externalIntegration.upsert({ where: { shop_provider: { shop, provider: "quickbooks" } }, create: { shop, provider: "quickbooks", encryptedSecret: encryptIntegrationSecret("oauth-pending"), status: "pending", config: { oauthState: state, redirectUri } }, update: { config: { oauthState: state, redirectUri }, status: "pending", lastError: null } });
      const authorize = new URL("https://appcenter.intuit.com/connect/oauth2"); authorize.searchParams.set("client_id", clientId); authorize.searchParams.set("response_type", "code"); authorize.searchParams.set("scope", "com.intuit.quickbooks.accounting"); authorize.searchParams.set("redirect_uri", redirectUri); authorize.searchParams.set("state", state);
      return redirect(authorize.toString());
    }
    if (intent === "quickbooks-sync") {
      const integration = await prisma.externalIntegration.findFirst({ where: { shop, provider: "quickbooks" } });
      if (!integration || integration.status !== "connected") throw new Error("Connect QuickBooks Online first.");
      const tokenData = JSON.parse(decryptIntegrationSecret(integration.encryptedSecret));
      let accessToken = tokenData.access_token; let refreshToken = tokenData.refresh_token;
      if (!accessToken || !refreshToken || !tokenData.realmId) throw new Error("QuickBooks authorization is incomplete. Reconnect the company.");
      if (Date.now() > Number(tokenData.expires_at || 0) - 120000) {
        const credentials = Buffer.from(`${process.env.QUICKBOOKS_CLIENT_ID}:${process.env.QUICKBOOKS_CLIENT_SECRET}`).toString("base64");
        const refreshed = await fetch("https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer", { method: "POST", headers: { Authorization: `Basic ${credentials}`, "content-type": "application/x-www-form-urlencoded", Accept: "application/json" }, body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken }) });
        const tokenBody: any = await refreshed.json(); if (!refreshed.ok) throw new Error(tokenBody.error_description || tokenBody.error || "QuickBooks token refresh failed. Reconnect the company.");
        accessToken = tokenBody.access_token; refreshToken = tokenBody.refresh_token; tokenData.access_token = accessToken; tokenData.refresh_token = refreshToken; tokenData.expires_at = Date.now() + Number(tokenBody.expires_in || 3600) * 1000;
        // Persist the rotated refresh token immediately: Intuit can invalidate the previous token after refresh.
        await prisma.externalIntegration.update({ where: { id: integration.id }, data: { encryptedSecret: encryptIntegrationSecret(JSON.stringify(tokenData)), status: "connected", lastError: null } });
      }
      const environment = (process.env.QUICKBOOKS_ENV || "sandbox").toLowerCase(); if (!["sandbox", "production"].includes(environment)) throw new Error("QUICKBOOKS_ENV must be sandbox or production.");
      const base = environment === "production" ? "https://quickbooks.api.intuit.com" : "https://sandbox-quickbooks.api.intuit.com";
      const apiHeaders = { Authorization: `Bearer ${accessToken}`, Accept: "application/json" };
      const companyResponse = await fetch(`${base}/v3/company/${encodeURIComponent(tokenData.realmId)}/companyinfo/${encodeURIComponent(tokenData.realmId)}?minorversion=75`, { headers: apiHeaders, signal: AbortSignal.timeout(15_000) }); const companyBody: any = await companyResponse.json(); if (!companyResponse.ok) throw new Error(companyBody.Fault?.Error?.[0]?.Message || "QuickBooks company details could not be loaded.");
      const end = new Date(); const start = new Date(end); start.setDate(start.getDate() - 30); const fmt = (d: Date) => d.toISOString().slice(0,10);
      const reportUrl = (name: string) => `${base}/v3/company/${encodeURIComponent(tokenData.realmId)}/reports/${name}?start_date=${fmt(start)}&end_date=${fmt(end)}&accounting_method=Accrual&minorversion=75`;
      const optionalFetch = (url: string) => fetch(url, { headers: apiHeaders, signal: AbortSignal.timeout(20_000) }).catch(() => null);
      const [reportResponse, cashFlowResponse, balanceResponse, accountsResult] = await Promise.all([
        fetch(reportUrl("ProfitAndLoss"), { headers: apiHeaders, signal: AbortSignal.timeout(20_000) }),
        optionalFetch(reportUrl("CashFlow")),
        optionalFetch(reportUrl("BalanceSheet")),
        fetchQuickBooksAccounts(base, tokenData.realmId, apiHeaders).catch(() => null),
      ]);
      const [reportBody, cashFlowBody, balanceBody]: any[] = await Promise.all([
        reportResponse.json(),
        cashFlowResponse ? cashFlowResponse.json().catch(() => ({})) : Promise.resolve({}),
        balanceResponse ? balanceResponse.json().catch(() => ({})) : Promise.resolve({}),
      ]);
      if (!reportResponse.ok) throw new Error(reportBody.Fault?.Error?.[0]?.Message || "QuickBooks Profit and Loss report could not be loaded.");
      const company = companyBody.CompanyInfo || {};
      const collectReportLines = (body: any) => {
        const lines: Array<{ section: string; label: string; amount: string }> = [];
        const walkRows = (rows: any[], section = "Other") => {
          for (const row of rows || []) {
            const nextSection = row.Header?.ColData?.[0]?.value || row.Header?.ColData?.[0]?.id || section;
            const cells = row.Summary?.ColData || row.ColData || [];
            if (cells.length >= 2) {
              const label = String(cells[0]?.value || row.Header?.ColData?.[0]?.value || "").trim();
              const amount = String(cells[cells.length - 1]?.value || "").trim();
              if (label && amount) lines.push({ section: String(nextSection).slice(0, 100), label: label.slice(0, 120), amount: amount.slice(0, 60) });
            }
            if (Array.isArray(row.Rows?.Row)) walkRows(row.Rows.Row, String(nextSection));
          }
        };
        walkRows(body?.Rows?.Row || []);
        return lines.slice(0, 200);
      };
      const reportLines = collectReportLines(reportBody);
      const cashFlowLines = cashFlowResponse?.ok ? collectReportLines(cashFlowBody) : [];
      const balanceSheetLines = balanceResponse?.ok ? collectReportLines(balanceBody) : [];
      const accounts = (accountsResult?.accounts ?? []).map((account: any) => normalizeQuickBooksAccount(account, String(company.CurrencyRef?.value || "USD"))).filter((account): account is NonNullable<ReturnType<typeof normalizeQuickBooksAccount>> => account !== null);
      const accountSummary = summarizeQuickBooksAccounts(accounts);
      const nextConfig = {
        realmId: tokenData.realmId,
        companyName: company.CompanyName || "QuickBooks company",
        country: company.Country || null,
        currency: company.CurrencyRef?.value || null,
        lastReportStart: fmt(start),
        lastReportEnd: fmt(end),
        lastReportName: reportBody.Header?.ReportName || "ProfitAndLoss",
        lastReportGeneratedAt: new Date().toISOString(),
        lastReportRows: reportLines.length,
        profitAndLossLines: reportLines,
        cashFlowLines,
        balanceSheetLines,
        accounts,
        accountCount: accounts.length,
        accountClassCounts: accountSummary.counts,
        accountBalanceSummary: accountSummary.balances,
        financialSyncWarnings: [
          ...(!cashFlowResponse?.ok ? ["Cash Flow report unavailable; P&L sync succeeded."] : []),
          ...(!balanceResponse?.ok ? ["Balance Sheet report unavailable; P&L sync succeeded."] : []),
          ...(!accountsResult ? ["Chart of Accounts unavailable; P&L sync succeeded."] : []),
          ...(accountsResult?.truncated ? ["Chart of Accounts reached the 5,000-account safety cap; run sync again after reviewing the company account count."] : []),
        ],
      };
      tokenData.expires_at = Number(tokenData.expires_at || Date.now()); await prisma.externalIntegration.update({ where: { id: integration.id }, data: { encryptedSecret: encryptIntegrationSecret(JSON.stringify(tokenData)), status: "connected", config: nextConfig, lastSyncedAt: new Date(), lastError: null } });
      return { ok: true, message: `QuickBooks connected: ${nextConfig.companyName}. Synced ${nextConfig.lastReportRows} Profit & Loss report lines for ${fmt(start)} to ${fmt(end)}.` };
    }
    if (intent === "save") {
      const provider = clean(form.get("provider"), 20) as Provider; const secret = clean(form.get("secret"), 4000);
      if (!PROVIDERS.includes(provider)) throw new Error("Unsupported provider.");
      if (!secret) throw new Error("Enter the API key.");
      await prisma.externalIntegration.upsert({ where: { shop_provider: { shop, provider } }, create: { shop, provider, encryptedSecret: encryptIntegrationSecret(secret), status: "configured" }, update: { encryptedSecret: encryptIntegrationSecret(secret), status: "configured", lastError: null } });
      return { ok: true, message: `${provider} credential saved encrypted. Run the connection test before using it.` };
    }
    if (intent === "disconnect") {
      const provider = clean(form.get("provider"), 30);
      await prisma.externalIntegration.deleteMany({ where: { shop, provider } });
      return { ok: true, message: `${provider} connection removed.` };
    }
    if (intent === "test") {
      const provider = clean(form.get("provider"), 20);
      const integration = await prisma.externalIntegration.findFirst({ where: { shop, provider } });
      if (!integration) throw new Error("Save this provider's API key first.");
      const secret = decryptIntegrationSecret(integration.encryptedSecret);
      let response: Response;
      if (provider === "shippo") response = await fetch("https://api.goshippo.com/addresses/?results=1", { headers: { Authorization: `ShippoToken ${secret}` } });
      else if (provider === "easypost") response = await fetch("https://api.easypost.com/v2/api_keys", { headers: { Authorization: "Basic " + Buffer.from(secret + ":").toString("base64") } });
      else if (provider === "stripe") response = await fetch("https://api.stripe.com/v1/account", { headers: { Authorization: `Bearer ${secret}` } });
      else throw new Error("Unknown provider.");
      const body: any = await response.json();
      if (!response.ok) throw new Error(body?.error?.message || body?.message || `${provider} connection failed (${response.status}).`);
      await prisma.externalIntegration.update({ where: { id: integration.id }, data: { status: "connected", lastError: null } });
      return { ok: true, message: `${provider} API authentication succeeded.` };
    }
    if (intent === "track") {
      const provider = clean(form.get("provider"), 20); const carrier = clean(form.get("carrier"), 60).toLowerCase(); const trackingCode = clean(form.get("trackingCode"), 120);
      if (!["shippo", "easypost"].includes(provider) || !trackingCode || (provider === "shippo" && !carrier)) throw new Error("Choose a carrier provider, enter a tracking number and select a carrier for Shippo.");
      const integration = await prisma.externalIntegration.findFirst({ where: { shop, provider } });
      if (!integration || integration.status !== "connected") throw new Error(`Connect and test ${provider} first.`);
      const secret = decryptIntegrationSecret(integration.encryptedSecret);
      let response: Response; let body: any;
      if (provider === "shippo") {
        response = await fetch("https://api.goshippo.com/tracks/", { method: "POST", headers: { Authorization: `ShippoToken ${secret}`, "content-type": "application/json" }, body: JSON.stringify({ carrier, tracking_number: trackingCode }), signal: AbortSignal.timeout(12_000) });
        body = await response.json();
      } else {
        response = await fetch("https://api.easypost.com/v2/trackers", { method: "POST", headers: { Authorization: "Basic " + Buffer.from(secret + ":").toString("base64"), "content-type": "application/json" }, body: JSON.stringify({ tracker: { tracking_code: trackingCode, ...(carrier ? { carrier } : {}) } }), signal: AbortSignal.timeout(12_000) });
        body = await response.json();
      }
      if (!response.ok) throw new Error(body?.detail || body?.error?.message || `${provider} tracking lookup failed (${response.status}).`);
      const tracker = body.tracker || body;
      const providerStatus = String(tracker.tracking_status?.status || tracker.status || "unknown").toLowerCase();
      const status = providerStatus === "return_to_sender" || providerStatus === "returning" ? "returned" : providerStatus;
      const exception = classifyShippingException(status);
      const statusDetail = tracker.tracking_status?.status_details || tracker.status_detail || tracker.status_details || null;
      const etaValue = tracker.eta || tracker.est_delivery_date || tracker.tracking_status?.eta;
      const etaDate = etaValue ? new Date(etaValue) : null;
      const events = tracker.tracking_history || tracker.tracking_details || [];
      const eventDates = events.map((event: any) => new Date(event.status_date || event.datetime || event.event_timestamp))
        .filter((date: Date) => Number.isFinite(date.getTime()));
      const lastEventAt = eventDates.length ? new Date(Math.max(...eventDates.map((date: Date) => date.getTime()))) : null;
      const carrierName = carrier || String(tracker.carrier || "unknown");
      await prisma.carrierTracking.upsert({
        where: { shop_provider_trackingCode: { shop, provider, trackingCode } },
        create: { shop, provider, carrier: carrierName, trackingCode, externalId: tracker.object_id || null, status, statusDetail: statusDetail ? String(statusDetail).slice(0, 500) : null, estimatedDelivery: etaDate && Number.isFinite(etaDate.getTime()) ? etaDate : null, lastEventAt, rawStatus: body },
        update: { carrier: carrierName, externalId: tracker.object_id || null, status, statusDetail: statusDetail ? String(statusDetail).slice(0, 500) : null, estimatedDelivery: etaDate && Number.isFinite(etaDate.getTime()) ? etaDate : null, lastEventAt, rawStatus: body, updatedAt: new Date() },
      });
      await prisma.shippingShipment.updateMany({ where: { shop, provider, trackingCode }, data: { lastTrackingSyncAt: new Date(), lastException: exception ? (statusDetail ? String(statusDetail).slice(0, 500) : exception) : null } });
      await prisma.externalIntegration.update({ where: { id: integration.id }, data: { lastSyncedAt: new Date(), lastError: null } });
      return { ok: true, message: exception ? `Tracking updated with shipment exception: ${exception}.` : `Tracking record updated: ${status}.` };
    }
    if (intent === "stripe-sync") {
      const integration = await prisma.externalIntegration.findFirst({ where: { shop, provider: "stripe" } });
      if (!integration) throw new Error("Connect Stripe first.");
      const secret = decryptIntegrationSecret(integration.encryptedSecret);
      let count = 0;
      let pages = 0;
      let hasMore = true;
      let startingAfter: string | undefined;
      // Stripe list endpoints are cursor-paginated. A bounded 10-page sync imports up to
      // 1,000 payouts per run; repeat syncs are safe because records are upserted by payout ID.
      while (hasMore && pages < 10) {
        const query = new URLSearchParams({ limit: "100" });
        if (startingAfter) query.set("starting_after", startingAfter);
        const response = await fetch(`https://api.stripe.com/v1/payouts?${query.toString()}`, {
          headers: { Authorization: `Bearer ${secret}` },
          signal: AbortSignal.timeout(15_000),
        });
        const body: any = await response.json();
        if (!response.ok) throw new Error(body?.error?.message || "Stripe payout sync failed.");
        const payouts = Array.isArray(body.data) ? body.data : [];
        for (const payout of payouts) {
          const amount = Number(payout.amount) / 100;
          const currency = String(payout.currency || "usd").toUpperCase();
          const externalRef = String(payout.id || "");
          const settlementDate = new Date(Number(payout.arrival_date || payout.created) * 1000);
          if (!externalRef || !Number.isFinite(amount) || !Number.isFinite(settlementDate.getTime())) continue;
          await prisma.settlementRecord.upsert({
            where: { shop_channel_externalRef: { shop, channel: "Stripe", externalRef } },
            create: { shop, channel: "Stripe", externalRef, currency, expectedAmount: amount, receivedAmount: 0, settlementDate, status: payout.status === "paid" ? "needs_review" : "pending", notes: `Stripe payout status: ${payout.status}. Bank receipt not yet matched.` },
            update: { currency, expectedAmount: amount, settlementDate, notes: `Stripe payout status: ${payout.status}. Bank receipt not yet matched.` },
          });
          count++;
        }
        hasMore = Boolean(body.has_more) && payouts.length > 0;
        startingAfter = payouts.length ? String(payouts[payouts.length - 1].id) : undefined;
        pages++;
      }
      await prisma.externalIntegration.update({ where: { id: integration.id }, data: { status: "connected", lastSyncedAt: new Date(), lastError: null } });
      const capped = hasMore;
      return { ok: true, message: `Synced ${count} Stripe payout records across ${pages} page(s)${capped ? " (1,000-record safety cap reached; run sync again for older payouts)" : ""}. They remain unmatched until a corresponding bank credit is found.` };
    }
    if (intent === "plaid-link-token") {
      const token = await plaidPost("/link/token/create", { user: { client_user_id: shop }, client_name: "ProfitPilot", products: ["transactions"], country_codes: ["US", "CA", "GB"], language: "en", webhook: process.env.PLAID_WEBHOOK_URL || undefined });
      return { ok: true, linkToken: token.link_token, message: "Opening your secure bank connection." };
    }
    if (intent === "plaid-exchange") {
      const publicToken = clean(form.get("publicToken"), 4000); if (!publicToken) throw new Error("Plaid public token missing.");
      const exchanged = await plaidPost("/item/public_token/exchange", { public_token: publicToken });
      await prisma.externalIntegration.upsert({ where: { shop_provider: { shop, provider: "plaid" } }, create: { shop, provider: "plaid", encryptedSecret: encryptIntegrationSecret(exchanged.access_token), status: "connected", config: { itemId: exchanged.item_id } }, update: { encryptedSecret: encryptIntegrationSecret(exchanged.access_token), status: "connected", config: { itemId: exchanged.item_id }, cursor: null, lastError: null } });
      return { ok: true, message: "Bank account connected. Run a bank transaction sync to import recent transactions." };
    }
    if (intent === "plaid-sync") {
      const integration = await prisma.externalIntegration.findFirst({ where: { shop, provider: "plaid" } });
      if (!integration) throw new Error("Connect a bank account through Plaid first.");
      const accessToken = decryptIntegrationSecret(integration.encryptedSecret); let cursor = integration.cursor || undefined; let pages = 0; let imported = 0; let hasMore = true;
      while (hasMore && pages < 5) {
        const result = await plaidPost("/transactions/sync", { access_token: accessToken, ...(cursor ? { cursor } : {}), count: 250 });
        for (const tx of [...(result.added || []), ...(result.modified || [])]) {
          const transactionDate = new Date(String(tx.date || "") + "T12:00:00.000Z");
          const amount = Number(tx.amount);
          if (!tx.transaction_id || !Number.isFinite(amount) || !Number.isFinite(transactionDate.getTime())) continue;
          await prisma.bankTransaction.upsert({
            where: { shop_provider_externalId: { shop, provider: "plaid", externalId: String(tx.transaction_id) } },
            create: { shop, provider: "plaid", externalId: String(tx.transaction_id), amount, currency: String(tx.iso_currency_code || tx.unofficial_currency_code || "USD"), description: String(tx.merchant_name || tx.name || "").slice(0,240), postedAt: transactionDate, rawData: tx },
            update: { amount, currency: String(tx.iso_currency_code || tx.unofficial_currency_code || "USD"), description: String(tx.merchant_name || tx.name || "").slice(0,240), postedAt: transactionDate, rawData: tx },
          });
          imported++;
        }
        // Plaid sends removed transaction IDs as deltas. Delete only unmatched rows;
        // matched bank credits remain as reconciliation audit evidence.
        const removedIds = (result.removed || []).map((tx: any) => String(tx.transaction_id || "")).filter(Boolean);
        if (removedIds.length) {
          await prisma.bankTransaction.deleteMany({
            where: { shop, provider: "plaid", externalId: { in: removedIds }, matchedPayoutRef: null },
          });
        }
        cursor = result.next_cursor; hasMore = Boolean(result.has_more); pages++;
      }
      await prisma.externalIntegration.update({ where: { id: integration.id }, data: { cursor: cursor || null, lastSyncedAt: new Date(), lastError: null, status: "connected" } });
      // Only auto-match clear inbound Stripe credits with exact amount and a close posting date.
      const pending = await prisma.settlementRecord.findMany({ where: { shop, channel: "Stripe", status: "needs_review" }, take: 100 });
      let matched = 0;
      for (const payout of pending) {
        const txs = await prisma.bankTransaction.findMany({ where: { shop, provider: "plaid", currency: payout.currency, matchedPayoutRef: null, postedAt: { gte: new Date(payout.settlementDate.getTime()-5*86400000), lte: new Date(payout.settlementDate.getTime()+5*86400000) }, amount: { lt: 0 } }, take: 100 });
        const tx = txs.find((t) => Math.abs(Math.abs(t.amount) - payout.expectedAmount) < 0.01 && /stripe/i.test(t.description || ""));
        if (!tx) continue;
        // Conditional claims prevent overlapping syncs from reusing one bank credit.
        const claimed = await prisma.$transaction(async (db) => {
          const bankClaim = await db.bankTransaction.updateMany({
            where: { id: tx.id, shop, matchedPayoutRef: null },
            data: { matchedPayoutRef: payout.externalRef },
          });
          if (bankClaim.count !== 1) return false;
          const payoutClaim = await db.settlementRecord.updateMany({
            where: { id: payout.id, shop, status: "needs_review" },
            data: {
              receivedAmount: payout.expectedAmount,
              status: "matched",
              notes: "Automatically matched to an inbound Stripe credit using exact amount, currency and a plus/minus 5-day posting window.",
            },
          });
          if (payoutClaim.count !== 1) {
            await db.bankTransaction.updateMany({
              where: { id: tx.id, shop, matchedPayoutRef: payout.externalRef },
              data: { matchedPayoutRef: null },
            });
            return false;
          }
          return true;
        });
        if (claimed) matched++;
      }
      return { ok: true, message: `Imported/updated ${imported} bank transactions across ${pages} page(s); matched ${matched} Stripe payout(s). More transactions may remain if Plaid reported additional pages.` };
    }
    throw new Error("Unknown integration action.");
  } catch (error) { return { ok: false, message: error instanceof Error ? error.message : "Integration request failed." }; }
};

declare global { interface Window { Plaid?: { create: (config: { token: string; onSuccess: (publicToken: string) => void; onExit?: () => void }) => { open: () => void } } } }
export default function Integrations() {
  const d = useLoaderData<typeof loader>(); const result = useActionData<typeof action>(); const submit = useSubmit();
  const directory = [
    { name: "Shopify", category: "Commerce", source: "shopify", detail: "Orders, products, inventory, customers and store revenue.", route: "/app", mode: "core" },
    { name: "Meta Ads", category: "Advertising", source: "meta", detail: "Campaign, ad set, ad, spend, creative and attributed conversion reporting.", route: "/app/ads", mode: "ads" },
    { name: "Google Ads", category: "Advertising", source: "google", detail: "Google campaign performance and advertising spend reporting.", route: "/app/ads", mode: "ads" },
    { name: "Shippo", category: "Shipping", source: "shippo", detail: "Live rate shopping, confirmed label purchase, shipment tracking, shipping-cost capture and optional Shopify fulfillment updates.", route: "/app/integrations", mode: "external" },
    { name: "EasyPost", category: "Shipping", source: "easypost", detail: "Live rate shopping, label purchase, tracking and shipping-cost capture.", route: "/app/integrations", mode: "external" },
    { name: "Stripe", category: "Payments", source: "stripe", detail: "Payout reporting; bank-side matching requires a supported bank feed.", route: "/app/integrations", mode: "external" },
    { name: "Plaid", category: "Banking", source: "plaid", detail: "Bank transaction import and cautious exact-amount payout matching; country and institution eligibility apply.", route: "/app/integrations", mode: "plaid" },
    { name: "Klaviyo", category: "Email & SMS", source: "klaviyo", detail: "Planned: campaign costs, flows, attributed revenue and customer engagement.", route: "/app/integrations", mode: "planned" },
    { name: "Google Analytics 4", category: "Analytics", source: "ga4", detail: "Planned: sessions, acquisition and conversion context.", route: "/app/integrations", mode: "planned" },
    { name: "Google Merchant Center", category: "Marketing", source: "merchant-center", detail: "Planned: product feed diagnostics and shopping performance context.", route: "/app/integrations", mode: "planned" },
    { name: "Mailchimp", category: "Email & SMS", source: "mailchimp", detail: "Planned: campaign and audience performance context.", route: "/app/integrations", mode: "planned" },
    { name: "Gorgias", category: "Customer Support", source: "gorgias", detail: "Planned: support volume, refunds and customer experience signals.", route: "/app/integrations", mode: "planned" },
    { name: "Recharge", category: "Subscriptions", source: "recharge", detail: "Planned: subscription revenue, churn and recurring customer value.", route: "/app/integrations", mode: "planned" },
    { name: "Attentive", category: "Email & SMS", source: "attentive", detail: "Planned: SMS campaign costs and attributed revenue.", route: "/app/integrations", mode: "planned" },
    { name: "ShipStation", category: "Shipping", source: "shipstation", detail: "Planned: fulfilment status and shipping-cost data.", route: "/app/integrations", mode: "planned" },
    { name: "TikTok Ads", category: "Advertising", source: "tiktok", detail: "Planned expansion: paid social campaign and creative reporting; this is advertising only, not a commerce channel.", route: "/app/ads", mode: "ads" },
    { name: "Pinterest Ads", category: "Advertising", source: "pinterest", detail: "Planned: campaign spend and conversion reporting.", route: "/app/ads", mode: "planned" },
    { name: "Snapchat Ads", category: "Advertising", source: "snapchat", detail: "Planned: campaign spend and conversion reporting.", route: "/app/ads", mode: "planned" },
    { name: "Microsoft Advertising", category: "Advertising", source: "microsoft-ads", detail: "Planned: search campaign spend and conversion reporting.", route: "/app/ads", mode: "planned" },
    { name: "AfterShip", category: "Shipping", source: "aftership", detail: "Planned: shipment tracking events and delivery performance.", route: "/app/integrations", mode: "planned" },
    { name: "Loop Returns", category: "Returns", source: "loop-returns", detail: "Planned: returns, exchanges and refund-cost signals.", route: "/app/integrations", mode: "planned" },
    { name: "QuickBooks Online", category: "Accounting", source: "quickbooks", detail: "OAuth connection and read-only company / Profit & Loss report sync.", route: "/app/integrations", mode: "quickbooks" },
    { name: "Xero", category: "Accounting", source: "xero", detail: "Planned: accounting exports and financial reconciliation.", route: "/app/reports", mode: "planned" },
  ];
  const connected = (provider: string) => d.integrations.find((i) => i.provider === provider);
  const integrationStatus = (item: typeof directory[number]) => {
    if (item.mode === "core") return "Core platform";
    if (item.mode === "ads") {
      const matches = d.adConnections.filter((x) => x.provider === item.source);
      return matches.some((x) => x.status === "connected") ? "Connected" : matches.length ? "Needs attention" : "Not connected";
    }
    if (item.mode === "planned") return "Planned";
    if (item.mode === "quickbooks") return connected("quickbooks")?.status === "connected" ? "Connected" : connected("quickbooks")?.status === "pending" ? "Authorization started" : d.quickbooksConfigured ? "Ready to connect" : "Needs credentials";
    if (item.mode === "plaid") return d.integrations.some((x) => x.provider === "plaid" && x.status === "connected") ? "Connected" : d.plaidConfigured ? "Ready to connect" : "Needs credentials";
    const match = d.integrations.find((x) => x.provider === item.source);
    return match?.status === "connected" ? "Connected" : match?.status === "configured" ? "Saved · test connection" : "Not connected";
  };
  useEffect(() => {
    const token = (result as any)?.linkToken; if (!token) return;
    const script = document.createElement("script"); script.src = "https://cdn.plaid.com/link/v2/stable/link-initialize.js"; script.async = true;
    script.onload = () => {
      if (!window.Plaid) return;
      window.Plaid.create({ token, onSuccess: (publicToken) => { const data = new FormData(); data.set("intent", "plaid-exchange"); data.set("publicToken", publicToken); submit(data, { method: "post" }); } }).open();
    };
    document.body.appendChild(script); return () => { script.remove(); };
  }, [(result as any)?.linkToken, submit]);
  return <s-page heading="Carrier & financial integrations">
    {result && <s-section><s-banner tone={result.ok ? "success" : "critical"}>{result.message}</s-banner></s-section>}
    {d.quickbooksMessage && <s-section><s-banner tone="info">{d.quickbooksMessage}</s-banner></s-section>}
    <s-section><s-banner tone="info" heading="Credentials stay server-side">API keys are encrypted before being stored. They are never returned to the browser. Save a key, test it, then use the relevant sync or tracking action. Live credentials can incur charges or create real shipments; use provider test keys until you are ready.</s-banner></s-section>
    <s-grid gridTemplateColumns="repeat(2,minmax(0,1fr))" gap="base">
      {(["shippo","easypost","stripe"] as const).map((provider) => <s-grid-item key={provider}><s-section heading={provider === "shippo" ? "Shippo" : provider === "easypost" ? "EasyPost" : "Stripe payouts"}>
        <s-badge tone={connected(provider)?.status === "connected" ? "success" : "warning"}>{connected(provider)?.status || "Not connected"}</s-badge>
        {connected(provider)?.lastSyncedAt && <s-text>Last synced: {new Date(connected(provider)!.lastSyncedAt!).toLocaleString()}</s-text>}
        <Form method="post"><input type="hidden" name="intent" value="save"/><input type="hidden" name="provider" value={provider}/><s-stack direction="block" gap="base"><s-password-field label={provider === "shippo" ? "Shippo API token" : provider === "easypost" ? "EasyPost API key" : "Stripe secret key"} name="secret" required/><s-button type="submit">Save encrypted key</s-button></s-stack></Form>
        <Form method="post"><input type="hidden" name="intent" value="test"/><input type="hidden" name="provider" value={provider}/><s-button type="submit">Test connection</s-button></Form>
        {provider === "stripe" && <Form method="post"><input type="hidden" name="intent" value="stripe-sync"/><s-button type="submit" variant="primary">Sync Stripe payouts</s-button></Form>}
        <Form method="post"><input type="hidden" name="intent" value="disconnect"/><input type="hidden" name="provider" value={provider}/><s-button type="submit" variant="tertiary">Disconnect</s-button></Form>
      </s-section></s-grid-item>)}
    </s-grid>
    <s-section heading="QuickBooks Online accounting">
      <s-paragraph>Connect a QuickBooks Online company through Intuit OAuth. ProfitPilot reads company details and the last 30 days of Profit & Loss report lines. It does not create or modify accounting records.</s-paragraph>
      <s-badge tone={connected("quickbooks")?.status === "connected" ? "success" : "warning"}>{connected("quickbooks")?.status || "Not connected"}</s-badge>
      {(d.quickbooksConfig as any)?.companyName && <s-text>Company: {(d.quickbooksConfig as any).companyName} · Currency: {(d.quickbooksConfig as any).currency || "Not provided"} · Last sync: {connected("quickbooks")?.lastSyncedAt ? new Date(connected("quickbooks")!.lastSyncedAt!).toLocaleString() : "Never"}</s-text>}
      <Form method="post"><input type="hidden" name="intent" value="quickbooks-connect"/><s-button type="submit" variant="primary" disabled={!d.quickbooksConfigured}>Connect QuickBooks Online</s-button></Form>
      {connected("quickbooks")?.status === "connected" && <Form method="post"><input type="hidden" name="intent" value="quickbooks-sync"/><s-button type="submit">Sync QuickBooks Profit & Loss</s-button></Form>}
      {!d.quickbooksConfigured && <s-banner tone="warning">Intuit credentials are not configured. Add QUICKBOOKS_CLIENT_ID and QUICKBOOKS_CLIENT_SECRET to the isolated Preview environment. Register this exact callback URL in your Intuit app: {d.quickbooksCallbackUrl}.</s-banner>}
      {Array.isArray((d.quickbooksConfig as any)?.profitAndLossLines) && (d.quickbooksConfig as any).profitAndLossLines.length > 0 && <><s-text>Profit & Loss report · {(d.quickbooksConfig as any).lastReportStart} to {(d.quickbooksConfig as any).lastReportEnd}</s-text><s-table><s-table-header-row><s-table-header>Section</s-table-header><s-table-header>Account / total</s-table-header><s-table-header>Amount</s-table-header></s-table-header-row><s-table-body>{(d.quickbooksConfig as any).profitAndLossLines.map((line: any, index: number) => <s-table-row key={`${line.section}-${line.label}-${index}`}><s-table-cell>{line.section}</s-table-cell><s-table-cell>{line.label}</s-table-cell><s-table-cell>{line.amount}</s-table-cell></s-table-row>)}</s-table-body></s-table></> }
      {Array.isArray((d.quickbooksConfig as any)?.financialSyncWarnings) && (d.quickbooksConfig as any).financialSyncWarnings.map((warning: string) => <s-banner tone="warning" key={warning}>{warning}</s-banner>)}
      {(["cashFlowLines", "balanceSheetLines"] as const).map((key) => {
        const lines = (d.quickbooksConfig as any)?.[key];
        if (!Array.isArray(lines) || !lines.length) return null;
        return <><s-text key={key}>{key === "cashFlowLines" ? "Cash Flow statement" : "Balance Sheet"} · {lines.length} rows</s-text><s-table key={key + "-table"}><s-table-header-row><s-table-header>Section</s-table-header><s-table-header>Account / total</s-table-header><s-table-header>Amount</s-table-header></s-table-header-row><s-table-body>{lines.map((line: any, index: number) => <s-table-row key={`${key}-${line.section}-${line.label}-${index}`}><s-table-cell>{line.section}</s-table-cell><s-table-cell>{line.label}</s-table-cell><s-table-cell>{line.amount}</s-table-cell></s-table-row>)}</s-table-body></s-table></>;
      })}
      {Array.isArray((d.quickbooksConfig as any)?.accounts) && (d.quickbooksConfig as any).accounts.length > 0 && <><s-text>Chart of Accounts · {(d.quickbooksConfig as any).accountCount} accounts imported (showing up to 25)</s-text><s-paragraph>Reporting classes: {Object.entries((d.quickbooksConfig as any).accountClassCounts || {}).map(([key, count]) => key.replaceAll("_", " ") + ": " + count).join(" · ")}</s-paragraph><s-table><s-table-header-row><s-table-header>Account</s-table-header><s-table-header>Reporting class</s-table-header><s-table-header>Type / subtype</s-table-header><s-table-header>Balance</s-table-header><s-table-header>Status</s-table-header></s-table-header-row><s-table-body>{(d.quickbooksConfig as any).accounts.slice(0,25).map((account: any) => <s-table-row key={account.id}><s-table-cell>{account.name}</s-table-cell><s-table-cell>{String(account.reportingClass || "unclassified").replaceAll("_", " ")}</s-table-cell><s-table-cell>{account.type}{account.subtype ? " / " + account.subtype : ""}</s-table-cell><s-table-cell>{account.currentBalance === null ? "—" : Number(account.currentBalance).toLocaleString(undefined,{style:"currency",currency:account.currency || "USD"})}</s-table-cell><s-table-cell>{account.active ? "Active" : "Inactive"}</s-table-cell></s-table-row>)}</s-table-body></s-table></>}
    </s-section>
    <s-section heading="Rate shop and purchase a shipping label">\n      <s-banner tone="warning" heading="Carrier charges">Purchasing a label charges the connected carrier account. Test with provider test credentials first. ProfitPilot requires a separate confirmation click for every label purchase.</s-banner>\n      <Form method="post"><input type="hidden" name="intent" value="shipping-rates"/><s-stack direction="block" gap="base"><s-select label="Shipping provider" name="provider"><s-option value="shippo">Shippo</s-option><s-option value="easypost">EasyPost</s-option></s-select><s-text-field label="Optional Shopify order name" name="orderName" placeholder="#1001"/><s-heading>Sender address</s-heading><s-text-field label="Name" name="fromName" required/><s-text-field label="Street address" name="fromStreet1" required/><s-text-field label="Address line 2" name="fromStreet2"/><s-text-field label="City" name="fromCity" required/><s-text-field label="State / province" name="fromState"/><s-text-field label="Postal code" name="fromZip" required/><s-text-field label="Country (2-letter code)" name="fromCountry" defaultValue="US" required/><s-text-field label="Phone" name="fromPhone"/><s-heading>Recipient address</s-heading><s-text-field label="Name" name="toName" required/><s-text-field label="Street address" name="toStreet1" required/><s-text-field label="Address line 2" name="toStreet2"/><s-text-field label="City" name="toCity" required/><s-text-field label="State / province" name="toState"/><s-text-field label="Postal code" name="toZip" required/><s-text-field label="Country (2-letter code)" name="toCountry" required/><s-text-field label="Phone" name="toPhone"/><s-heading>Package dimensions (inches) and weight (ounces)</s-heading><s-grid gridTemplateColumns="repeat(2,minmax(0,1fr))" gap="base"><s-grid-item><s-number-field label="Length" name="length" min={0.01} step={0.1} required/></s-grid-item><s-grid-item><s-number-field label="Width" name="width" min={0.01} step={0.1} required/></s-grid-item><s-grid-item><s-number-field label="Height" name="height" min={0.01} step={0.1} required/></s-grid-item><s-grid-item><s-number-field label="Weight (oz)" name="weight" min={0.01} step={0.1} required/></s-grid-item></s-grid><s-button type="submit" variant="primary">Compare live shipping rates</s-button></s-stack></Form>\n      {d.shipments.filter((shipment) => shipment.status === "quoted").map((shipment) => <s-section key={shipment.id} heading={`${shipment.provider} quote · ${new Date(shipment.createdAt).toLocaleString()}`}>{(Array.isArray(shipment.rates) ? shipment.rates as any[] : []).map((rate) => <s-stack key={rate.id} direction="inline" gap="base" alignItems="center"><s-text>{rate.carrier} · {rate.service} · {rate.amount.toFixed(2)} {rate.currency}{rate.deliveryDays ? ` · ${rate.deliveryDays} days` : ""}</s-text><Form method="post"><input type="hidden" name="intent" value="shipping-buy"/><input type="hidden" name="quoteId" value={shipment.id}/><input type="hidden" name="rateId" value={rate.id}/><s-button type="submit" variant="primary">Purchase label</s-button></Form></s-stack>)}<Form method="post"><input type="hidden" name="intent" value="shipping-cancel"/><input type="hidden" name="shipmentId" value={shipment.id}/><s-button type="submit" variant="secondary">Cancel quote</s-button></Form></s-section>)}\n      {d.shipments.filter((shipment) => shipment.status !== "quoted").map((shipment) => <s-section key={shipment.id} heading={`${shipment.provider} · ${shipment.status}`}>{shipment.trackingCode && <s-text>Tracking: {shipment.trackingCode}</s-text>}{shipment.amount !== null && <s-text>Cost: {shipment.amount} {shipment.currency}</s-text>}{shipment.status === "purchased" && shipment.labelUrl && <s-link href={shipment.labelUrl} target="_blank">Open shipping label</s-link>}{shipment.status === "purchased" && shipment.orderId && shipment.trackingCode && <><s-text>Shopify fulfillment: {shipment.fulfillmentStatus}</s-text>{shipment.fulfillmentStatus !== "fulfilled" && shipment.fulfillmentStatus !== "processing" && shipment.fulfillmentStatus !== "unknown" && <Form method="post"><input type="hidden" name="intent" value="shipping-fulfill"/><input type="hidden" name="shipmentId" value={shipment.id}/><label><input type="checkbox" name="notifyCustomer" value="true"/> Notify customer with Shopify shipping confirmation</label><s-button type="submit" variant="primary">Update Shopify fulfillment</s-button></Form>}</>}{shipment.status === "purchase_unknown" && <s-banner tone="warning">Purchase result is uncertain. Check your carrier dashboard before taking further action; ProfitPilot has locked this quote to prevent duplicate charges.</s-banner>}{shipment.status === "purchased" && <Form method="post"><input type="hidden" name="intent" value="shipping-void"/><input type="hidden" name="shipmentId" value={shipment.id}/><s-button type="submit" variant="secondary">Void / refund label</s-button></Form>}{shipment.status === "refund_pending" && <s-banner tone="warning">Carrier refund submitted; waiting for confirmation. No refund credit has been counted yet.</s-banner>}{shipment.status === "refund_pending" && <Form method="post"><input type="hidden" name="intent" value="shipping-refund-sync"/><input type="hidden" name="shipmentId" value={shipment.id}/><s-button type="submit" variant="secondary">Check refund status</s-button></Form>}{shipment.status === "refund_rejected" && <s-banner tone="warning">Carrier rejected the refund request. Review carrier eligibility and contact the carrier if needed.</s-banner>}{shipment.status === "void_unknown" && <s-banner tone="warning">Void result is uncertain. Check the carrier dashboard before retrying to avoid duplicate refund requests.</s-banner>}{shipment.status === "voided" && <s-banner tone="success">Carrier confirmed this label was voided.</s-banner>}{shipment.lastException && <s-banner tone="warning">Shipment exception: {shipment.lastException}</s-banner>}</s-section>)}\n    </s-section>\n    <s-section heading="Track a shipment">
      <Form method="post"><input type="hidden" name="intent" value="track"/><s-stack direction="block" gap="base"><s-select label="Tracking provider" name="provider"><s-option value="shippo">Shippo</s-option><s-option value="easypost">EasyPost</s-option></s-select><s-text-field label="Carrier (required for Shippo; optional for EasyPost)" name="carrier" placeholder="usps, ups, fedex"/><s-text-field label="Tracking number" name="trackingCode" required/><s-button type="submit" variant="primary">Look up tracking</s-button></s-stack></Form>
      {d.tracking.length > 0 && <s-table><s-table-header-row><s-table-header>Tracking number</s-table-header><s-table-header>Provider</s-table-header><s-table-header>Carrier</s-table-header><s-table-header>Status</s-table-header><s-table-header>Updated</s-table-header></s-table-header-row><s-table-body>{d.tracking.map((t) => <s-table-row key={t.id}><s-table-cell>{t.trackingCode}</s-table-cell><s-table-cell>{t.provider}</s-table-cell><s-table-cell>{t.carrier}</s-table-cell><s-table-cell>{t.status}{t.statusDetail ? ` · ${t.statusDetail}` : ""}</s-table-cell><s-table-cell>{new Date(t.updatedAt).toLocaleString()}</s-table-cell></s-table-row>)}</s-table-body></s-table>}
    </s-section>
    <s-section heading="Connect a bank feed with Plaid">
      {d.plaidConfigured ? <><Form method="post"><input type="hidden" name="intent" value="plaid-link-token"/><s-button type="submit" variant="primary">Connect bank account securely</s-button></Form><Form method="post"><input type="hidden" name="intent" value="plaid-sync"/><s-button type="submit">Sync bank transactions & match payouts</s-button></Form></> : <s-banner tone="warning">Plaid is not configured. Add PLAID_CLIENT_ID, PLAID_SECRET and PLAID_ENV in Vercel Preview environment variables to enable secure bank linking.</s-banner>}
      <s-paragraph>Plaid Link handles bank authentication. ProfitPilot imports transactions and only auto-matches clear inbound Stripe credits when currency, amount and settlement date align. Ambiguous matches remain for manual review. Plaid country and institution coverage depends on your account and region.</s-paragraph>
    </s-section>
    <s-section heading="Recent payout reconciliation">
      {d.settlements.length ? <s-table><s-table-header-row><s-table-header>Provider reference</s-table-header><s-table-header>Expected</s-table-header><s-table-header>Received</s-table-header><s-table-header>Status</s-table-header></s-table-header-row><s-table-body>{d.settlements.map((p) => <s-table-row key={p.id}><s-table-cell>{p.channel} · {p.externalRef}</s-table-cell><s-table-cell>{p.expectedAmount.toFixed(2)} {p.currency}</s-table-cell><s-table-cell>{p.receivedAmount.toFixed(2)} {p.currency}</s-table-cell><s-table-cell>{p.status}</s-table-cell></s-table-row>)}</s-table-body></s-table> : <s-paragraph>No connected-provider payout records yet.</s-paragraph>}
    </s-section>
    <s-section heading="Integration directory">
      <s-banner tone="info" heading="Connect your Shopify business stack">The directory separates working connectors from planned integrations. A listing does not mean an account is connected; credentials, OAuth approval and provider permissions may be required.</s-banner>
      <s-grid gridTemplateColumns="repeat(2,minmax(0,1fr))" gap="base">
        {directory.map((item) => {
          const status = integrationStatus(item);
          const tone = status === "Connected" || status === "Core platform" ? "success" : status === "Planned" ? "info" : "warning";
          return <s-grid-item key={item.source}><s-section heading={item.name}>
            <s-badge tone={tone}>{status}</s-badge>
            <s-text>{item.category}</s-text>
            <s-paragraph>{item.detail}</s-paragraph>
            <s-button href={item.route} variant="secondary">{item.mode === "planned" ? "View integration status" : "Manage connection"}</s-button>
          </s-section></s-grid-item>;
        })}
      </s-grid>
      <s-paragraph>More providers will be added only after their authentication, data mapping, sync reliability and disconnect controls are implemented and tested. ProfitPilot will not advertise a planned connector as live.</s-paragraph>
    </s-section>
  </s-page>;
}
export const headers: HeadersFunction = (args) => boundary.headers(args);
