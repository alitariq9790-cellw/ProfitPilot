import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Form, useActionData, useLoaderData } from "react-router";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import prisma from "../db.server";
import { getProfitSnapshot } from "../lib/profit.server";

const money = (v: number, c: string) => new Intl.NumberFormat("en-US", { style: "currency", currency: c, maximumFractionDigits: 0 }).format(v);
const clean = (v: FormDataEntryValue | null) => String(v ?? "").trim();

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = session.shop;
  const [snapshot, ads, competitorPrices, actions, inventoryResponse] = await Promise.all([
    getProfitSnapshot(admin, shop, "30"),
    prisma.metaAdInsightDaily.findMany({ where: { shop, spendDate: { gte: new Date(Date.now() - 30 * 86400000) } }, orderBy: { spend: "desc" }, take: 100 }),
    prisma.competitorPriceObservation.findMany({ where: { shop }, orderBy: { observedAt: "desc" }, take: 20 }),
    prisma.aiOperatorAction.findMany({ where: { shop }, orderBy: { createdAt: "desc" }, take: 30 }),
    admin.graphql(`#graphql query AutopilotInventory { productVariants(first: 100) { edges { node { id sku title inventoryQuantity product { title } } } } }`).then((r: Response) => r.json()).catch(() => null),
  ]);
  const adMap = new Map<string, any>();
  for (const row of ads) { const a = adMap.get(row.adId) ?? { id: row.adId, name: row.adName, spend: 0, value: 0, purchases: 0, currency: row.currency }; a.spend += row.spend; a.value += row.purchaseValue; a.purchases += row.purchases; adMap.set(row.adId, a); }
  const adSummary = [...adMap.values()].map(a => ({ ...a, roas: a.spend > 0 ? a.value / a.spend : 0 })).sort((a,b) => a.roas - b.roas);
  const inventoryRows = inventoryResponse?.data?.productVariants?.edges?.map((e: any) => e.node) ?? [];
  const soldByTitle = new Map<string, number>(snapshot.products.map((p: any) => [p.title, p.units]));
  const inventoryRisks = inventoryRows.map((p: any) => { const sold = soldByTitle.get(p.product?.title) ?? 0; const daily = sold / 30; const stock = Number(p.inventoryQuantity ?? 0); return { ...p, sold30d: sold, daysCover: daily > 0 ? stock / daily : null }; }).filter((p: any) => p.inventoryQuantity != null && (p.inventoryQuantity <= 5 || (p.daysCover != null && p.daysCover < 14)));
  const recommendations = [
    ...snapshot.alerts.map((a: any) => ({ title: a.title, detail: a.detail, type: "profit_review" })),
    ...(snapshot.missingCostLines > 0 ? [{ title: "Complete missing product costs", detail: `${snapshot.missingCostLines} order lines are missing a captured unit cost. Add costs before relying on product profit.`, type: "cost_data" }] : []),
    ...(adSummary.some(a => a.spend > 0 && a.roas < 1) ? [{ title: "Review low-return Meta ads", detail: `${adSummary.filter(a => a.spend > 0 && a.roas < 1).length} ads have Meta-reported ROAS below 1.0x. Check Shopify profit and attribution before changing budgets.`, type: "ad_review" }] : []),
    ...inventoryRisks.slice(0, 10).map((p: any) => ({ title: `Inventory risk: ${p.product?.title || p.title}`, detail: `${p.inventoryQuantity} units available${p.daysCover == null ? "" : `; about ${p.daysCover.toFixed(1)} days of cover at the last-30-day sales rate`}. Check supplier lead time before reordering.`, type: "inventory_review" })),
    ...(snapshot.estimatedProfit < 0 ? [{ title: "Investigate negative estimated profit", detail: "Recorded costs exceed estimated revenue. Review pricing, fulfillment and expense records.", type: "profit_recovery" }] : []),
  ];
  const businessHealth = Math.max(0, Math.min(100, Math.round(70 + snapshot.storeMargin * 0.7 - snapshot.missingCostLines * 0.5 - recommendations.length * 4)));
  return { shop, snapshot, adSummary, competitorPrices, actions, recommendations, inventoryRisks, inventoryChecked: inventoryRows.length, businessHealth };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request); const shop = session.shop; const form = await request.formData(); const intent = clean(form.get("intent"));
  try {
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
      await prisma.aiOperatorAction.updateMany({ where: { id, shop, status: "pending_approval" }, data: { status, approvedBy: "shop_admin" } });
      return { ok: true, message: status === "approved" ? "Approval recorded only; no external action was executed." : "Recommendation rejected." };
    }
    if (intent === "record-outcome") {
      const id = clean(form.get("id")); const outcome = clean(form.get("outcome")).slice(0,1000); const impact = Number(form.get("profitImpact"));
      if (!id || !outcome || !Number.isFinite(impact)) throw new Error("Enter an outcome note and a valid estimated profit impact.");
      await prisma.aiOperatorAction.updateMany({ where: { id, shop, status: "approved" }, data: { status: "completed", executedAt: new Date(), result: { outcome, estimatedProfitImpact: impact, recordedBy: "shop_admin", manuallyRecorded: true } } });
      return { ok: true, message: "Outcome recorded manually. Profit impact is merchant-reported, not independently verified." };
    }
    return { ok: false, message: "Unknown Autopilot action." };
  } catch (error) { return { ok: false, message: error instanceof Error ? error.message : "Autopilot action failed." }; }
};

export default function Autopilot() {
  const d = useLoaderData<typeof loader>(); const result = useActionData<typeof action>(); const s = d.snapshot;
  const goal = d.actions.find((a: any) => a.actionType === "monthly_profit_goal" && a.status === "active_goal"); const goalTarget = Number((goal?.proposedPayload as any)?.target || 0);
  return <s-page heading="Autopilot — AI Business Operator">
    <s-section><s-banner tone="info" heading="Decision support with merchant control">Autopilot currently uses transparent rules and connected store data. It generates recommendations and what-if estimates. External changes to prices, inventory, Meta budgets or customer communications are not executed; a tested, permissioned action connector is still required.</s-banner>{result && <s-banner tone={result.ok ? "success" : "critical"}>{result.message}{(result as any).simulation && <s-paragraph>Estimated profit: {money((result as any).simulation.base,(result as any).simulation.currency)} → {money((result as any).simulation.estimated,(result as any).simulation.currency)} ({money((result as any).simulation.delta,(result as any).simulation.currency)}). {(result as any).simulation.assumptions}</s-paragraph>}</s-banner>}</s-section>
    <s-section heading="Business health"><s-grid gridTemplateColumns="repeat(3,minmax(0,1fr))" gap="base"><s-grid-item><s-heading>{d.businessHealth}/100</s-heading><s-text>Indicative health score</s-text></s-grid-item><s-grid-item><s-heading>{money(s.estimatedProfit,s.currency)}</s-heading><s-text>30-day estimated profit</s-text></s-grid-item><s-grid-item><s-heading>{s.storeMargin.toFixed(1)}%</s-heading><s-text>Estimated margin</s-text></s-grid-item></s-grid><s-paragraph>Rule-based indicator, not an audited score. It reflects margin, missing cost coverage and detected alerts.</s-paragraph></s-section>
    <s-section heading="ProfitPilot recommendation workflow"><s-paragraph>Refresh current 30-day profit alerts and add any new items to the human approval queue. Existing pending items with the same title are not duplicated.</s-paragraph><Form method="post"><input type="hidden" name="intent" value="queue-current-alerts"/><s-button submit variant="primary">Generate approval queue</s-button></Form></s-section>
    <s-section heading="Profit risks and opportunities">{d.recommendations.length === 0 ? <s-banner tone="success">No rule-based issues detected from currently available data. This does not guarantee all costs are captured.</s-banner> : d.recommendations.map((r: any,i: number)=><s-section key={`${r.type}-${i}`} heading={r.title}><s-paragraph>{r.detail}</s-paragraph><Form method="post"><input type="hidden" name="intent" value="queue-recommendation"/><input type="hidden" name="title" value={r.title}/><input type="hidden" name="explanation" value={r.detail}/><input type="hidden" name="type" value={r.type}/><s-button submit>Queue for approval</s-button></Form></s-section>)}</s-section>
    <s-section heading="Meta advertising autopilot"><s-paragraph>Ranking uses Meta-reported purchase value divided by spend. It is not verified incremental profit or reconciled Shopify attribution.</s-paragraph>{d.adSummary.length === 0 ? <s-banner tone="warning">No synced Meta ad insights found for the last 30 days. Connect and sync Meta Ads.</s-banner> : <s-table><s-table-header-row><s-table-header>Ad</s-table-header><s-table-header>Spend</s-table-header><s-table-header>Purchase value</s-table-header><s-table-header>ROAS</s-table-header></s-table-header-row>{d.adSummary.slice(0,15).map((a: any)=><s-table-row key={a.id}><s-table-cell>{a.name}</s-table-cell><s-table-cell>{money(a.spend,a.currency)}</s-table-cell><s-table-cell>{money(a.value,a.currency)}</s-table-cell><s-table-cell>{a.roas.toFixed(2)}x</s-table-cell></s-table-row>)}</s-table>}</s-section>
    <s-section heading="Inventory autopilot"><s-paragraph>{d.inventoryChecked} Shopify variants checked. Low stock (5 or fewer units) and estimated cover below 14 days are flagged using last-30-day product sales. Match by product title, so variant-level sales velocity is approximate.</s-paragraph>{d.inventoryRisks.length ? <s-table><s-table-header-row><s-table-header>Product</s-table-header><s-table-header>SKU</s-table-header><s-table-header>Stock</s-table-header><s-table-header>Days cover</s-table-header></s-table-header-row>{d.inventoryRisks.slice(0,20).map((p: any)=><s-table-row key={p.id}><s-table-cell>{p.product?.title || p.title}</s-table-cell><s-table-cell>{p.sku || "—"}</s-table-cell><s-table-cell>{p.inventoryQuantity}</s-table-cell><s-table-cell>{p.daysCover == null ? "Insufficient sales" : p.daysCover.toFixed(1)}</s-table-cell></s-table-row>)}</s-table> : <s-paragraph>No low-stock risks identified from the variants returned.</s-paragraph>}<s-link href="/app/operations">Open supplier and draft purchase-order records</s-link></s-section>
    <s-section heading="Profit scenario simulator"><s-paragraph>Simple sensitivity estimate, not a demand forecast. Assumes unit sales and conversion remain unchanged.</s-paragraph><Form method="post"><input type="hidden" name="intent" value="simulate"/><s-stack direction="block" gap="base"><s-number-field name="priceChange" label="Average selling price change (%)" defaultValue="5"/><s-number-field name="adChange" label="Advertising spend change (%)" defaultValue="0"/><s-button submit variant="primary">Calculate scenario</s-button></s-stack></Form></s-section>
    <s-section heading="Monthly profit goal"><s-paragraph>{goalTarget > 0 ? `Current goal: ${money(goalTarget,s.currency)} per month.` : "Set a monthly net profit target."}</s-paragraph><Form method="post"><input type="hidden" name="intent" value="set-goal"/><s-stack direction="inline" gap="base"><s-number-field name="target" label="Monthly net profit target" min="1"/><input type="hidden" name="currency" value={s.currency}/><s-button submit>Save goal</s-button></s-stack></Form></s-section>
    <s-section heading="Customer intelligence and competitor pricing"><s-paragraph>Customer cohorts and retention analytics are available in the existing customer intelligence area. Competitor pricing uses merchant-recorded observations; automatic competitor crawling is not enabled.</s-paragraph><s-link href="/app/customers">Open customer intelligence</s-link><s-text>{d.competitorPrices.length} competitor price observations recorded.</s-text><s-link href="/app/operations">Review competitor prices and suppliers</s-link></s-section>
    <s-section heading="Approval and outcome tracking"><s-paragraph>Approval records a decision only. Carry out approved changes yourself, then record the observed outcome. Profit impact is merchant-reported.</s-paragraph>{d.actions.filter((a: any)=>a.status === "pending_approval").map((a: any)=><s-section key={a.id} heading={a.title}><s-paragraph>{a.explanation}</s-paragraph><Form method="post"><input type="hidden" name="intent" value="review-action"/><input type="hidden" name="id" value={a.id}/><s-stack direction="inline"><button type="submit" name="status" value="approved">Approve record</button><button type="submit" name="status" value="rejected">Reject</button></s-stack></Form></s-section>)}{d.actions.filter((a: any)=>a.status === "approved").map((a: any)=><s-section key={a.id} heading={`Record outcome: ${a.title}`}><Form method="post"><input type="hidden" name="intent" value="record-outcome"/><input type="hidden" name="id" value={a.id}/><s-stack direction="block"><s-text-field label="What happened after the change?" name="outcome" required/><s-number-field label={`Estimated profit impact (${s.currency})`} name="profitImpact"/><s-button submit>Record outcome</s-button></s-stack></Form></s-section>)}</s-section>
  </s-page>;
}
export const headers: HeadersFunction = (args) => boundary.headers(args);
