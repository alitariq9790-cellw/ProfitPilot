import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { createHash } from "node:crypto";
import { decryptToken } from "../lib/ad-platforms.server";
import { Form, useActionData, useLoaderData } from "react-router";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import prisma from "../db.server";
import { getProfitSnapshot } from "../lib/profit.server";
import { hasActiveAutomateSubscription, requireAutomateEntitlement } from "../lib/automate-entitlement.server";

const money = (v: number, c: string) => new Intl.NumberFormat("en-US", { style: "currency", currency: c, maximumFractionDigits: 0 }).format(v);
const clean = (v: FormDataEntryValue | null) => String(v ?? "").trim();

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  requireAutomateEntitlement(await hasActiveAutomateSubscription(admin));
  const shop = session.shop;
  const [snapshot, ads, competitorPrices, actions, inventoryResponse, permissions] = await Promise.all([
    getProfitSnapshot(admin, shop, "30"),
    prisma.metaAdInsightDaily.findMany({ where: { shop, spendDate: { gte: new Date(Date.now() - 30 * 86400000) } }, orderBy: { spend: "desc" }, take: 100 }),
    prisma.competitorPriceObservation.findMany({ where: { shop }, orderBy: { observedAt: "desc" }, take: 20 }),
    prisma.aiOperatorAction.findMany({ where: { shop }, orderBy: { createdAt: "desc" }, take: 30 }),
    admin.graphql(`#graphql query AutopilotInventory { productVariants(first: 250) { edges { node { id sku title inventoryQuantity inventoryItem { id } product { title } } pageInfo { hasNextPage endCursor } } } locations(first: 250) { edges { node { id name } } } }`).then((r: Response) => r.json()).catch(() => null),
    prisma.aiOperatorPermission.findMany({ where: { shop }, orderBy: { actionType: "asc" } }),
  ]);
  // Keep identical ad IDs from separate Meta accounts/currencies isolated.
  const adMap = new Map<string, any>();
  for (const row of ads) {
    const key = `${row.externalAccountId}::${row.currency}::${row.adId}`;
    const a = adMap.get(key) ?? { key, id: row.adId, externalAccountId: row.externalAccountId, name: row.adName, spend: 0, value: 0, purchases: 0, currency: row.currency };
    a.spend += row.spend; a.value += row.purchaseValue; a.purchases += row.purchases; adMap.set(key, a);
  }
  const adSummary = [...adMap.values()].map(a => ({ ...a, roas: a.spend > 0 ? a.value / a.spend : 0 })).sort((a,b) => a.roas - b.roas);
  const campaignMap = new Map<string, any>();
  for (const row of ads) {
    if (!row.campaignId) continue;
    const key = `${row.externalAccountId}::${row.campaignId}`;
    const item = campaignMap.get(key) || { key, externalAccountId: row.externalAccountId, campaignId: row.campaignId, name: row.campaignName || row.campaignId, spend: 0, value: 0, purchases: 0, impressions: 0, clicks: 0, frequency: 0, frequencyRows: 0, currency: row.currency };
    item.spend += row.spend; item.value += row.purchaseValue; item.purchases += row.purchases; item.impressions += row.impressions; item.clicks += row.clicks;
    if (row.frequency != null) { item.frequency += row.frequency; item.frequencyRows += 1; }
    campaignMap.set(key, item);
  }
  const metaCampaigns = [...campaignMap.values()].map((item) => ({ ...item, roas: item.spend > 0 ? item.value / item.spend : 0, ctr: item.impressions > 0 ? item.clicks / item.impressions * 100 : 0, averageFrequency: item.frequencyRows ? item.frequency / item.frequencyRows : null })).sort((a,b) => b.spend - a.spend).slice(0,100);
  const inventoryConnection = inventoryResponse?.data?.productVariants;
  const inventoryRows: any[] = inventoryConnection?.edges?.map((e: any) => e.node) ?? [];
  let inventoryCursor: string | null = inventoryConnection?.pageInfo?.endCursor ?? null;
  let inventoryHasNextPage = Boolean(inventoryConnection?.pageInfo?.hasNextPage);
  // Shopify permits up to 250 variants per page. Scan multiple pages so large
  // catalogs are not silently reduced to the first page; retain a hard cap.
  while (inventoryHasNextPage && inventoryRows.length < 5000 && inventoryCursor) {
    const pageResponse = await admin.graphql(`#graphql query AutopilotInventoryPage($after: String!) {
      productVariants(first: 250, after: $after) {
        edges { node { id sku title inventoryQuantity inventoryItem { id } product { title } } }
        pageInfo { hasNextPage endCursor }
      }
    }`, { variables: { after: inventoryCursor } });
    const pageBody: any = await pageResponse.json();
    if (pageBody.errors?.length) throw new Error("Shopify inventory pagination failed. Retry the inventory scan.");
    const page = pageBody.data?.productVariants;
    if (!page) throw new Error("Shopify returned an incomplete inventory page.");
    inventoryRows.push(...(page.edges ?? []).map((edge: any) => edge.node));
    inventoryHasNextPage = Boolean(page.pageInfo?.hasNextPage);
    inventoryCursor = page.pageInfo?.endCursor ?? null;
  }
  const inventoryScanCapped = inventoryHasNextPage;
  const inventoryVariants = inventoryRows.map((v: any) => ({ id: v.id, sku: v.sku || "", inventoryItemId: v.inventoryItem?.id, title: (v.product?.title || v.title) + (v.sku ? " · " + v.sku : "") }));
  const locations = inventoryResponse?.data?.locations?.edges?.map((e: any) => e.node) ?? [];
  // Profit snapshot product IDs are Shopify variant GIDs; join velocity at
  // variant level so one fast-selling variant does not distort its siblings.
  const soldByVariant = new Map<string, number>(snapshot.products.map((p: any) => [p.id, p.units]));
  const inventoryRisks = inventoryRows.map((p: any) => {
    const sold = soldByVariant.get(p.id) ?? 0;
    const daily = sold / 30;
    const stock = Number(p.inventoryQuantity ?? 0);
    return { ...p, sold30d: sold, daysCover: daily > 0 ? stock / daily : null };
  }).filter((p: any) => p.inventoryQuantity != null && (p.inventoryQuantity <= 5 || (p.daysCover != null && p.daysCover < 14)));
  const recommendations = [
    ...snapshot.alerts.map((a: any) => ({ title: a.title, detail: a.detail, type: "profit_review" })),
    ...(snapshot.missingCostLines > 0 ? [{ title: "Complete missing product costs", detail: `${snapshot.missingCostLines} order lines are missing a captured unit cost. Add costs before relying on product profit.`, type: "cost_data" }] : []),
    ...(adSummary.some(a => a.spend > 0 && a.roas < 1) ? [{ title: "Review low-return Meta ads", detail: `${adSummary.filter(a => a.spend > 0 && a.roas < 1).length} ads have Meta-reported ROAS below 1.0x. Check Shopify profit and attribution before changing budgets.`, type: "ad_review" }] : []),
    ...metaCampaigns.filter((campaign) => campaign.spend >= 50 && campaign.roas < 1 && campaign.purchases <= 1).slice(0, 5).map((campaign) => ({ title: `Potential campaign pause: ${campaign.name}`, detail: `Last-30-day Meta reporting shows ${money(campaign.spend, campaign.currency)} spend, ${campaign.roas.toFixed(2)}x reported ROAS and ${campaign.purchases.toFixed(0)} purchases. This is a review signal, not proof of unprofitability: validate Shopify orders, attribution windows, campaign objective and contribution margin before pausing.`, type: "meta_campaign_pause_candidate", campaignKey: campaign.key, campaignRoas: campaign.roas, campaignSpend: campaign.spend })),
    ...inventoryRisks.slice(0, 10).map((p: any) => ({ title: `Inventory risk: ${p.product?.title || p.title}`, detail: `${p.inventoryQuantity} units available${p.daysCover == null ? "" : `; about ${p.daysCover.toFixed(1)} days of cover at the last-30-day sales rate`}. Check supplier lead time before reordering.`, type: "inventory_review" })),
    ...(snapshot.estimatedProfit < 0 ? [{ title: "Investigate negative estimated profit", detail: "Recorded costs exceed estimated revenue. Review pricing, fulfillment and expense records.", type: "profit_recovery" }] : []),
  ];
  const businessHealth = Math.max(0, Math.min(100, Math.round(70 + snapshot.storeMargin * 0.7 - snapshot.missingCostLines * 0.5 - recommendations.length * 4)));
  return { shop, snapshot, adSummary, metaCampaigns, competitorPrices, actions, recommendations, inventoryRisks, inventoryChecked: inventoryRows.length, inventoryScanCapped, businessHealth, inventoryVariants, locations, permissions };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request); requireAutomateEntitlement(await hasActiveAutomateSubscription(admin)); const shop = session.shop; const form = await request.formData(); const intent = clean(form.get("intent"));
  let executingActionId: string | null = null;
  try {
    if (intent === "inventory-permission") {
      const enabled = clean(form.get("enabled")) === "true";
      const maxQuantity = Number(form.get("maxQuantity"));
      if (!Number.isInteger(maxQuantity) || maxQuantity < 1 || maxQuantity > 1000) throw new Error("Maximum approved inventory adjustment must be between 1 and 1,000 units.");
      await prisma.aiOperatorPermission.upsert({
        where: { shop_actionType: { shop, actionType: "inventory_adjustment" } },
        create: { shop, actionType: "inventory_adjustment", enabled, requiresApproval: true, maxQuantity },
        update: { enabled, requiresApproval: true, maxQuantity },
      });
      return { ok: true, message: enabled ? "Inventory execution permission enabled. Every adjustment still requires an explicit approval click." : "Inventory execution permission disabled. Approved actions will not change Shopify stock." };
    }
    if (intent === "meta-marketing-permission") {
      const enabled = clean(form.get("enabled")) === "true";
      if (enabled) {
        const connections = await prisma.adPlatformConnection.findMany({ where: { shop, provider: "meta", status: "connected" } });
        const capable = connections.some((connection: any) => String(connection.scopes || "").split(/[ ,]+/).includes("ads_management"));
        if (!capable) throw new Error("Reconnect Meta with the ads_management permission before enabling campaign actions.");
      }
      await prisma.aiOperatorPermission.upsert({
        where: { shop_actionType: { shop, actionType: "meta_campaign_pause" } },
        create: { shop, actionType: "meta_campaign_pause", enabled, requiresApproval: true },
        update: { enabled, requiresApproval: true },
      });
      return { ok: true, message: enabled ? "Meta campaign pause permission enabled. Every pause still requires a separate approval click." : "Meta campaign execution disabled." };
    }
    if (intent === "queue-meta-campaign-pause") {
      const selection = clean(form.get("campaign"));
      const reason = clean(form.get("reason")).slice(0, 500);
      const [accountId, campaignId] = selection.split("::");
      if (!accountId || !campaignId) throw new Error("Choose a synced Meta campaign.");
      const permission = await prisma.aiOperatorPermission.findUnique({ where: { shop_actionType: { shop, actionType: "meta_campaign_pause" } } });
      if (!permission?.enabled) throw new Error("Enable Meta campaign pause permission first.");
      const connection = await prisma.adPlatformConnection.findFirst({ where: { shop, provider: "meta", externalAccountId: accountId, status: "connected" } });
      if (!connection || !String(connection.scopes || "").split(/[ ,]+/).includes("ads_management")) throw new Error("A connected Meta account with ads_management permission is required.");
      const campaign = await prisma.metaAdInsightDaily.findFirst({ where: { shop, externalAccountId: accountId, campaignId }, orderBy: { spendDate: "desc" } });
      if (!campaign) throw new Error("Campaign not found in this store's synced Meta data.");
      await prisma.aiOperatorAction.create({ data: { shop, actionType: "meta_campaign_pause", title: "Pause Meta campaign: " + (campaign.campaignName || campaignId), explanation: reason || "Merchant-requested campaign pause. Review recent performance and confirm before execution.", proposedPayload: { provider: "meta", externalAccountId: accountId, campaignId, desiredStatus: "PAUSED", requiresHumanApproval: true }, status: "pending_approval" } });
      return { ok: true, message: "Campaign pause queued for approval. The Meta campaign has not been changed." };
    }
    if (intent === "queue-inventory-adjustment") {
      const variantId = clean(form.get("variantId"));
      const locationId = clean(form.get("locationId"));
      const quantity = Number(form.get("quantity"));
      const reason = clean(form.get("reason")).slice(0, 300);
      if (!variantId || !locationId || !Number.isInteger(quantity) || quantity < 1 || quantity > 1000) throw new Error("Choose a variant and location and enter a positive quantity up to 1,000.");
      const response = await admin.graphql("#graphql query OperatorVariant($id: ID!) { node(id: $id) { ... on ProductVariant { id sku title inventoryItem { id } product { title } } } }", { variables: { id: variantId } });
      const body: any = await response.json(); const variant = body.data?.node;
      if (body.errors?.length || !variant?.inventoryItem?.id) throw new Error("Shopify variant could not be verified for inventory adjustment.");
      const locationResponse = await admin.graphql("#graphql query OperatorLocation($id: ID!) { node(id: $id) { ... on Location { id name isActive } } }", { variables: { id: locationId } });
      const locationBody: any = await locationResponse.json(); const location = locationBody.data?.node;
      if (locationBody.errors?.length || !location?.id || location.isActive === false) throw new Error("Choose an active Shopify location belonging to this store.");
      const permission = await prisma.aiOperatorPermission.findUnique({ where: { shop_actionType: { shop, actionType: "inventory_adjustment" } } });
      if (!permission?.enabled) throw new Error("Enable inventory execution permission before creating an executable proposal.");
      if (permission.maxQuantity == null || quantity > permission.maxQuantity) throw new Error("Quantity exceeds the configured inventory execution limit.");
      const title = "Restock " + (variant.product?.title || variant.title) + " by " + quantity + " units";
      await prisma.aiOperatorAction.create({ data: { shop, actionType: "inventory_adjustment", title, explanation: reason || "Merchant-created inventory restock proposal. Review the variant, location and quantity before approving.", proposedPayload: { inventoryItemId: variant.inventoryItem.id, variantId, sku: variant.sku || "", locationId, quantity, requiresHumanApproval: true }, status: "pending_approval" } });
      return { ok: true, message: "Inventory adjustment queued. Shopify stock has not changed; approval is required." };
    }
    if (intent === "queue-recommendation") {
      const title = clean(form.get("title")).slice(0,120); const explanation = clean(form.get("explanation")).slice(0,1500); const type = clean(form.get("type")).slice(0,60);
      if (!title || !explanation) throw new Error("Recommendation details are required.");
      await prisma.aiOperatorAction.create({ data: { shop, actionType: type || "autopilot_review", title, explanation, proposedPayload: { source: "autopilot_rules", requiresHumanApproval: true, externalExecutionEnabled: false }, status: "pending_approval" } });
      return { ok: true, message: "Queued for approval. No store or advertising changes were made." };
    }
    if (intent === "queue-current-alerts") {
      const current = await getProfitSnapshot(admin, shop, "30");
      const candidates = [
        ...current.alerts.map((a: any) => ({ title: String(a.title).slice(0, 120), explanation: String(a.detail).slice(0, 1500), actionType: "profit_review" })),
        ...(current.missingCostLines > 0 ? [{ title: "Complete missing product costs", explanation: `${current.missingCostLines} Shopify order lines are missing captured unit costs. Review product costs before relying on estimated contribution profit.`, actionType: "cost_data" }] : []),
        ...(current.estimatedProfit < 0 ? [{ title: "Review negative estimated profit", explanation: "Recorded costs exceed estimated revenue in the latest 30-day snapshot. Review pricing, fulfillment and expense records.", actionType: "profit_recovery" }] : []),
      ];
      const existing = await prisma.aiOperatorAction.findMany({ where: { shop, status: "pending_approval" }, select: { title: true }, take: 100 });
      const titles = new Set(existing.map((a: any) => a.title));
      const fresh = candidates.filter((a: any) => !titles.has(a.title));
      if (fresh.length) await prisma.aiOperatorAction.createMany({ data: fresh.map((a: any) => ({ shop, actionType: a.actionType, title: a.title, explanation: a.explanation, proposedPayload: { source: "profitpilot_rule_workflow", requiresHumanApproval: true, externalExecutionEnabled: false }, status: "pending_approval" })) });
      return { ok: true, message: `${fresh.length} new recommendation(s) added to the approval queue. No store, customer or advertising changes were executed.` };
    }
    if (intent === "set-goal") {
      const target = Number(form.get("target")); if (!Number.isFinite(target) || target <= 0) throw new Error("Enter a monthly profit target greater than zero.");
      await prisma.aiOperatorAction.create({ data: { shop, actionType: "monthly_profit_goal", title: "Monthly net profit goal", explanation: `Merchant-defined monthly profit target: ${target}.`, proposedPayload: { target, currency: clean(form.get("currency")) || "USD", goalType: "monthly_net_profit" }, status: "active_goal" } });
      return { ok: true, message: "Monthly profit goal saved." };
    }
    if (intent === "simulate") {
      const priceChange = Number(form.get("priceChange")); const adChange = Number(form.get("adChange"));
      if (!Number.isFinite(priceChange) || priceChange < -50 || priceChange > 100) throw new Error("Price change must be between -50% and 100%.");
      if (!Number.isFinite(adChange) || adChange < -100 || adChange > 200) throw new Error("Ad spend change must be between -100% and 200%.");
      const s = await getProfitSnapshot(admin, shop, "30"); const delta = s.revenue * priceChange / 100 - s.adSpend * adChange / 100;
      return { ok: true, simulation: { base: s.estimatedProfit, estimated: s.estimatedProfit + delta, delta, currency: s.currency, assumptions: `Assumes sales volume remains unchanged after a ${priceChange}% price change and ad spend changes by ${adChange}%. No price elasticity or conversion effect is modelled.` } };
    }
    if (intent === "review-action") {
      const id = clean(form.get("id")); const status = clean(form.get("status")); if (!["approved", "rejected"].includes(status)) throw new Error("Invalid review decision.");
      const record = await prisma.aiOperatorAction.findFirst({ where: { id, shop, status: "pending_approval" } });
      if (!record) throw new Error("Pending action not found.");
      if (status === "rejected") {
        const changed = await prisma.aiOperatorAction.updateMany({ where: { id: record.id, shop, status: "pending_approval" }, data: { status: "rejected", approvedBy: "shop_admin" } });
        if (changed.count !== 1) throw new Error("This action was already reviewed by another request.");
        return { ok: true, message: "Recommendation rejected." };
      }
      if (status === "approved" && record.actionType === "inventory_adjustment") {
        const permission = await prisma.aiOperatorPermission.findUnique({ where: { shop_actionType: { shop, actionType: "inventory_adjustment" } } });
        if (!permission?.enabled) throw new Error("Inventory execution permission is disabled. Enable it before approving this action.");
        const payload: any = record.proposedPayload;
        const quantity = Number(payload.quantity);
        if (!payload.inventoryItemId || !payload.locationId || !Number.isInteger(quantity) || quantity < 1 || permission.maxQuantity == null || quantity > permission.maxQuantity) throw new Error("Approved inventory action failed the configured quantity limit.");
        const claimed = await prisma.aiOperatorAction.updateMany({ where: { id: record.id, shop, status: "pending_approval" }, data: { status: "executing", approvedBy: "shop_admin" } });
        if (claimed.count !== 1) throw new Error("This action is already being processed or has already been reviewed.");
        executingActionId = record.id;
        const hash = createHash("sha256").update(shop + ":" + record.id).digest("hex");
        const idempotencyKey = hash.slice(0,8) + "-" + hash.slice(8,12) + "-4" + hash.slice(13,16) + "-a" + hash.slice(17,20) + "-" + hash.slice(20,32);
        const response = await admin.graphql(`#graphql mutation ExecuteApprovedInventory($input: InventoryAdjustQuantitiesInput!, $idempotencyKey: String!) {
          inventoryAdjustQuantities(input: $input) @idempotent(key: $idempotencyKey) { userErrors { field message } inventoryAdjustmentGroup { id createdAt } }
        }`, { variables: { idempotencyKey, input: { reason: "received", name: "available", referenceDocumentUri: "profitpilot://ai-operator/" + record.id, changes: [{ delta: quantity, inventoryItemId: payload.inventoryItemId, locationId: payload.locationId }] } } });
        const body: any = await response.json(); const errors = body.data?.inventoryAdjustQuantities?.userErrors || body.errors || [];
        if (errors.length) throw new Error(errors.map((e: any) => e.message).join("; "));
        const groupId = body.data?.inventoryAdjustQuantities?.inventoryAdjustmentGroup?.id || null;
        await prisma.$transaction(async (tx) => {
          await tx.inventoryAdjustment.create({ data: { shop, channel: "Shopify", sku: payload.sku || "", quantity, reason: "Approved ProfitPilot AI Operator inventory adjustment", reference: record.id } });
          const finalized = await tx.aiOperatorAction.updateMany({ where: { id: record.id, shop, status: "executing" }, data: { status: "completed", executedAt: new Date(), result: { executed: true, inventoryAdjustmentGroupId: groupId, quantity, locationId: payload.locationId, approvedBy: "shop_admin" } } });
          if (finalized.count !== 1) throw new Error("Inventory adjustment was sent to Shopify, but the action record could not be finalized. Reconcile this action before retrying.");
        });
        return { ok: true, message: "Approved inventory action executed in Shopify. Stock increased by " + quantity + " units." };
      }
      if (status === "approved" && record.actionType === "meta_campaign_pause") {
        const permission = await prisma.aiOperatorPermission.findUnique({ where: { shop_actionType: { shop, actionType: "meta_campaign_pause" } } });
        const payload: any = record.proposedPayload;
        if (!permission?.enabled || payload.desiredStatus !== "PAUSED") throw new Error("Meta campaign pause permission is disabled or the proposed action is invalid.");
        const connection = await prisma.adPlatformConnection.findFirst({ where: { shop, provider: "meta", externalAccountId: String(payload.externalAccountId), status: "connected" } });
        if (!connection || !String(connection.scopes || "").split(/[ ,]+/).includes("ads_management")) throw new Error("The connected Meta account does not have ads_management permission.");
        const version = process.env.META_GRAPH_VERSION || "v27.0";
        const token = decryptToken(connection.accessTokenEncrypted);
        const claimed = await prisma.aiOperatorAction.updateMany({ where: { id: record.id, shop, status: "pending_approval" }, data: { status: "executing", approvedBy: "shop_admin" } });
        if (claimed.count !== 1) throw new Error("This action is already being processed or has already been reviewed.");
        executingActionId = record.id;
        const response = await fetch(`https://graph.facebook.com/${version}/${encodeURIComponent(String(payload.campaignId))}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ status: "PAUSED", access_token: token }) });
        const body: any = await response.json();
        if (!response.ok || body.error || body.success !== true) throw new Error(body.error?.message || "Meta did not confirm the campaign pause.");
        await prisma.aiOperatorAction.updateMany({ where: { id: record.id, shop, status: "executing" }, data: { status: "completed", approvedBy: "shop_admin", executedAt: new Date(), result: { executed: true, provider: "meta", campaignId: payload.campaignId, status: "PAUSED" } } });
        return { ok: true, message: "Approved Meta campaign was paused successfully." };
      }
      const approved = await prisma.aiOperatorAction.updateMany({ where: { id: record.id, shop, status: "pending_approval" }, data: { status: "approved", approvedBy: "shop_admin" } });
      if (approved.count !== 1) throw new Error("This action was already reviewed by another request.");
      return { ok: true, message: "Approval recorded. No external action was executed for this recommendation." };
    }
    if (intent === "record-outcome") {
      const id = clean(form.get("id")); const outcome = clean(form.get("outcome")).slice(0,1000); const impact = Number(form.get("profitImpact"));
      if (!id || !outcome || !Number.isFinite(impact)) throw new Error("Enter an outcome note and a valid estimated profit impact.");
      await prisma.aiOperatorAction.updateMany({ where: { id, shop, status: "approved" }, data: { status: "completed", executedAt: new Date(), result: { outcome, estimatedProfitImpact: impact, recordedBy: "shop_admin", manuallyRecorded: true } } });
      return { ok: true, message: "Outcome recorded manually. Profit impact is merchant-reported, not independently verified." };
    }
    return { ok: false, message: "Unknown Autopilot action." };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Autopilot action failed.";
    if (executingActionId) {
      await prisma.aiOperatorAction.updateMany({
        where: { id: executingActionId, shop, status: "executing" },
        data: { status: "execution_review_required", result: { reviewRequired: true, error: message, note: "The provider request may have succeeded or failed. Verify the Shopify inventory level or Meta campaign status before retrying." } },
      });
    }
    return { ok: false, message: executingActionId ? message + " The action was moved to manual verification; do not retry until the provider state is checked." : message };
  }
};

export default function Autopilot() {
  const d = useLoaderData<typeof loader>(); const result = useActionData<typeof action>(); const s = d.snapshot;
  const goal = d.actions.find((a: any) => a.actionType === "monthly_profit_goal" && a.status === "active_goal"); const goalTarget = Number((goal?.proposedPayload as any)?.target || 0);
  return <s-page heading="Autopilot — AI Business Operator">
    <s-section><s-banner tone="info" heading="Decision support with merchant control">Autopilot uses transparent recommendations and an approval-gated Shopify inventory connector. Inventory adjustments can execute only after the merchant enables the permission, approves a specific proposal, and the Shopify app has write_inventory access. Ad budgets, prices, discounts and customer messages are not automatically changed.</s-banner>{result && <s-banner tone={result.ok ? "success" : "critical"}>{result.message}{(result as any).simulation && <s-paragraph>Estimated profit: {money((result as any).simulation.base,(result as any).simulation.currency)} → {money((result as any).simulation.estimated,(result as any).simulation.currency)} ({money((result as any).simulation.delta,(result as any).simulation.currency)}). {(result as any).simulation.assumptions}</s-paragraph>}</s-banner>}</s-section>
    <s-section heading="Business health"><s-grid gridTemplateColumns="repeat(3,minmax(0,1fr))" gap="base"><s-grid-item><s-heading>{d.businessHealth}/100</s-heading><s-text>Indicative health score</s-text></s-grid-item><s-grid-item><s-heading>{money(s.estimatedProfit,s.currency)}</s-heading><s-text>30-day estimated profit</s-text></s-grid-item><s-grid-item><s-heading>{s.storeMargin.toFixed(1)}%</s-heading><s-text>Estimated margin</s-text></s-grid-item></s-grid><s-paragraph>Rule-based indicator, not an audited score. It reflects margin, missing cost coverage and detected alerts.</s-paragraph></s-section>
    <s-section heading="Permissioned inventory execution">
      <s-banner tone="warning">Enabling this permission allows an explicit approval click to increase available stock in the selected Shopify location. Every action is limited by the quantity cap below. This does not buy stock or send supplier payments.</s-banner>
      <Form method="post"><input type="hidden" name="intent" value="inventory-permission"/><s-stack direction="block" gap="base"><label><input type="checkbox" name="enabled" value="true" defaultChecked={Boolean(d.permissions.find((p: any) => p.actionType === "inventory_adjustment")?.enabled)}/> Allow approved inventory adjustments to execute in Shopify</label><s-number-field name="maxQuantity" label="Maximum units per approved action" min={1} max={1000} step={1} defaultValue={String(d.permissions.find((p: any) => p.actionType === "inventory_adjustment")?.maxQuantity || 50)}/><s-button type="submit">Save execution permission</s-button></s-stack></Form>
      <Form method="post"><input type="hidden" name="intent" value="queue-inventory-adjustment"/><s-stack direction="block" gap="base"><s-select label="Shopify product variant" name="variantId" required>{d.inventoryVariants.filter((v: any) => v.inventoryItemId).map((v: any) => <s-option key={v.id} value={v.id}>{v.title}</s-option>)}</s-select><s-select label="Shopify location" name="locationId" required>{d.locations.map((loc: any) => <s-option key={loc.id} value={loc.id}>{loc.name}</s-option>)}</s-select><s-number-field name="quantity" label="Units to add" min={1} max={1000} step={1} required/><s-text-field name="reason" label="Reason / approval context"/><s-button type="submit" variant="primary">Create inventory action for approval</s-button></s-stack></Form>
    </s-section>
    <s-section heading="ProfitPilot recommendation workflow"><s-paragraph>Refresh current 30-day profit alerts and add any new items to the human approval queue. Existing pending items with the same title are not duplicated.</s-paragraph><Form method="post"><input type="hidden" name="intent" value="queue-current-alerts"/><s-button type="submit" variant="primary">Generate approval queue</s-button></Form></s-section>
    <s-section heading="Profit risks and opportunities">{d.recommendations.length === 0 ? <s-banner tone="success">No rule-based issues detected from currently available data. This does not guarantee all costs are captured.</s-banner> : d.recommendations.map((r: any,i: number)=><s-section key={`${r.type}-${i}`} heading={r.title}><s-paragraph>{r.detail}</s-paragraph>{r.type === "meta_campaign_pause_candidate" ? <Form method="post"><input type="hidden" name="intent" value="queue-meta-campaign-pause"/><input type="hidden" name="campaign" value={r.campaignKey}/><input type="hidden" name="reason" value={r.detail}/><s-button type="submit" variant="primary" disabled={!d.permissions.find((p: any) => p.actionType === "meta_campaign_pause")?.enabled}>Queue campaign pause for approval</s-button><s-text>Requires Meta pause permission and ads_management access. Nothing changes until you separately approve the queued action.</s-text></Form> : <Form method="post"><input type="hidden" name="intent" value="queue-recommendation"/><input type="hidden" name="title" value={r.title}/><input type="hidden" name="explanation" value={r.detail}/><input type="hidden" name="type" value={r.type}/><s-button type="submit">Queue for approval</s-button></Form>}</s-section>)}</s-section>
    <s-section heading="Meta advertising autopilot"><s-paragraph>Ranking uses Meta-reported purchase value divided by spend. It is not verified incremental profit or reconciled Shopify attribution.</s-paragraph><s-banner tone="warning">Autonomous marketing actions are limited to pausing a Meta campaign. ProfitPilot will never change budgets or launch campaigns without a separate feature and explicit permission. Each pause requires your approval.</s-banner><Form method="post"><input type="hidden" name="intent" value="meta-marketing-permission"/><s-stack direction="block" gap="base"><label><input type="checkbox" name="enabled" value="true" defaultChecked={Boolean(d.permissions.find((p: any) => p.actionType === "meta_campaign_pause")?.enabled)}/> Allow ProfitPilot to pause Meta campaigns after my approval</label><s-button type="submit">Save Meta action permission</s-button></s-stack></Form><Form method="post"><input type="hidden" name="intent" value="queue-meta-campaign-pause"/><s-stack direction="block" gap="base"><s-select label="Campaign to pause" name="campaign" required>{d.metaCampaigns.map((campaign: any)=><s-option key={campaign.key} value={campaign.key}>{campaign.name} · {campaign.currency} · {campaign.spend.toFixed(2)} spend</s-option>)}</s-select><s-text-field label="Why should this campaign be paused?" name="reason" placeholder="e.g. sustained low ROAS and negative contribution margin"/><s-button type="submit" variant="primary" disabled={!d.permissions.find((p: any) => p.actionType === "meta_campaign_pause")?.enabled}>Queue campaign pause for approval</s-button></s-stack></Form>{d.adSummary.length === 0 ? <s-banner tone="warning">No synced Meta ad insights found for the last 30 days. Connect and sync Meta Ads.</s-banner> : <s-table><s-table-header-row><s-table-header>Ad</s-table-header><s-table-header>Spend</s-table-header><s-table-header>Purchase value</s-table-header><s-table-header>ROAS</s-table-header></s-table-header-row>{d.adSummary.slice(0,15).map((a: any)=><s-table-row key={a.key}><s-table-cell>{a.name}</s-table-cell><s-table-cell>{money(a.spend,a.currency)}</s-table-cell><s-table-cell>{money(a.value,a.currency)}</s-table-cell><s-table-cell>{a.roas.toFixed(2)}x</s-table-cell></s-table-row>)}</s-table>}</s-section>
    <s-section heading="Inventory autopilot"><s-paragraph>{d.inventoryChecked} Shopify variants checked (up to 5,000 per scan, paginated in batches of 250). Low stock (5 or fewer units) and estimated cover below 14 days are flagged using last-30-day variant-level sales where available. Variants without observed sales are flagged only by the low-stock threshold.</s-paragraph>{d.inventoryScanCapped && <s-banner tone="warning">This store has more than 250 variants. The current scan is capped; some inventory risks may not appear yet.</s-banner>}{d.inventoryRisks.length ? <s-table><s-table-header-row><s-table-header>Product</s-table-header><s-table-header>SKU</s-table-header><s-table-header>Stock</s-table-header><s-table-header>Days cover</s-table-header></s-table-header-row>{d.inventoryRisks.slice(0,20).map((p: any)=><s-table-row key={p.id}><s-table-cell>{p.product?.title || p.title}</s-table-cell><s-table-cell>{p.sku || "—"}</s-table-cell><s-table-cell>{p.inventoryQuantity}</s-table-cell><s-table-cell>{p.daysCover == null ? "Insufficient sales" : p.daysCover.toFixed(1)}</s-table-cell></s-table-row>)}</s-table> : <s-paragraph>No low-stock risks identified from the variants returned.</s-paragraph>}<s-link href="/app/operations">Open supplier and draft purchase-order records</s-link></s-section>
    <s-section heading="Profit scenario simulator"><s-paragraph>Simple sensitivity estimate, not a demand forecast. Assumes unit sales and conversion remain unchanged.</s-paragraph><Form method="post"><input type="hidden" name="intent" value="simulate"/><s-stack direction="block" gap="base"><s-number-field name="priceChange" label="Average selling price change (%)" defaultValue="5"/><s-number-field name="adChange" label="Advertising spend change (%)" defaultValue="0"/><s-button type="submit" variant="primary">Calculate scenario</s-button></s-stack></Form></s-section>
    <s-section heading="Monthly profit goal"><s-paragraph>{goalTarget > 0 ? `Current goal: ${money(goalTarget,s.currency)} per month.` : "Set a monthly net profit target."}</s-paragraph><Form method="post"><input type="hidden" name="intent" value="set-goal"/><s-stack direction="inline" gap="base"><s-number-field name="target" label="Monthly net profit target" min={1}/><input type="hidden" name="currency" value={s.currency}/><s-button type="submit">Save goal</s-button></s-stack></Form></s-section>
    <s-section heading="Customer intelligence and competitor pricing"><s-paragraph>Customer cohorts and retention analytics are available in the existing customer intelligence area. Competitor pricing uses merchant-recorded observations; automatic competitor crawling is not enabled.</s-paragraph><s-link href="/app/customers">Open customer intelligence</s-link><s-text>{d.competitorPrices.length} competitor price observations recorded.</s-text><s-link href="/app/operations">Review competitor prices and suppliers</s-link></s-section>
    <s-section heading="Approval and outcome tracking"><s-paragraph>Inventory proposals execute in Shopify only when the inventory permission is enabled and you approve the exact proposal. Meta campaign pause proposals execute only when the Meta permission is enabled, the connected token has ads_management scope and you approve the exact proposal. Other recommendations remain decision records.</s-paragraph>{d.actions.filter((a: any)=>["executing","execution_review_required"].includes(a.status)).map((a: any)=><s-banner key={a.id} tone="warning" heading={"Execution needs verification: " + a.title}>This action has been claimed for execution. Do not approve or retry it automatically. Verify the corresponding Shopify inventory adjustment or Meta campaign status before taking further action.</s-banner>)}{d.actions.filter((a: any)=>a.status === "pending_approval").map((a: any)=><s-section key={a.id} heading={a.title}><s-paragraph>{a.explanation}</s-paragraph><Form method="post"><input type="hidden" name="intent" value="review-action"/><input type="hidden" name="id" value={a.id}/><s-stack direction="inline"><button type="submit" name="status" value="approved">Approve record</button><button type="submit" name="status" value="rejected">Reject</button></s-stack></Form></s-section>)}{d.actions.filter((a: any)=>a.status === "approved").map((a: any)=><s-section key={a.id} heading={`Record outcome: ${a.title}`}><Form method="post"><input type="hidden" name="intent" value="record-outcome"/><input type="hidden" name="id" value={a.id}/><s-stack direction="block"><s-text-field label="What happened after the change?" name="outcome" required/><s-number-field label={`Estimated profit impact (${s.currency})`} name="profitImpact"/><s-button type="submit">Record outcome</s-button></s-stack></Form></s-section>)}</s-section>
  </s-page>;
}
export const headers: HeadersFunction = (args) => boundary.headers(args);
