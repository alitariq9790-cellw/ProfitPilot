import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Form, useActionData, useLoaderData } from "react-router";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import prisma from "../db.server";
const channels = ["Meta Ads", "Google Ads", "TikTok Ads", "Pinterest Ads", "Influencer", "Affiliate", "Other"];
export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request); const url = new URL(request.url);
  const daysRaw = url.searchParams.get("range"); const days = ["30","90","365"].includes(daysRaw ?? "") ? Number(daysRaw) : 30;
  const since = new Date(); since.setDate(since.getDate()-days);
  const [spend, shopResponse] = await Promise.all([prisma.marketingSpend.findMany({ where:{ shop:session.shop, spendDate:{gte:since} }, orderBy:{spendDate:"desc"} }), admin.graphql("#graphql query MarketingShopCurrency { shop { currencyCode } }")]);
  const shopData = await shopResponse.json();
  const currency = shopData.data?.shop?.currencyCode ?? "USD";
  const ordersQuery = `#graphql query MarketingBlendedMetrics($after:String,$query:String!){ orders(first:100,after:$after,sortKey:CREATED_AT,reverse:true,query:$query){edges{cursor node{currentTotalPriceSet{shopMoney{amount}} customer{id numberOfOrders}}} pageInfo{hasNextPage endCursor}}}`;
  let after: string | null = null; let hasNext = true; let sales = 0; const newBuyers = new Set<string>(); let loadedOrders = 0;
  while (hasNext && loadedOrders < 10000) {
    const response: Response = await admin.graphql(ordersQuery, { variables: { after, query: `created_at:>=${since.toISOString()}` } });
    const body: any = await response.json(); if (body.errors?.length) throw new Error(body.errors.map((e:any)=>e.message).join("; "));
    const connection: any = body.data?.orders; const edges = connection?.edges ?? [];
    for (const edge of edges) { const order = edge.node; sales += Number(order.currentTotalPriceSet?.shopMoney?.amount ?? 0); loadedOrders++; if (order.customer?.id && Number(order.customer.numberOfOrders ?? 0) <= 1) newBuyers.add(order.customer.id); }
    hasNext = Boolean(connection?.pageInfo?.hasNextPage); after = connection?.pageInfo?.endCursor ?? null;
    if (!after && hasNext) throw new Error("Marketing analytics pagination stopped unexpectedly.");
  }
  return { spend, days, currency, sales, newCustomers: newBuyers.size, loadedOrders, capped: loadedOrders >= 10000 && hasNext };
};
export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request); const form = await request.formData(); const intent=String(form.get("intent")??"create");
  if(intent==="delete") { const id=String(form.get("id")??""); await prisma.marketingSpend.deleteMany({where:{id,shop:session.shop}}); return {success:true,message:"Marketing spend entry deleted."}; }
  const channel=String(form.get("channel")??""); const campaign=String(form.get("campaign")??"").trim(); const amount=Number(form.get("amount")); const date=String(form.get("spendDate")??""); const notes=String(form.get("notes")??"").trim();
  if(!channels.includes(channel)||!Number.isFinite(amount)||amount<=0) return {success:false,message:"Choose a channel and enter a valid positive amount."};
  const spendDate=date?new Date(`${date}T12:00:00`):new Date(); if(Number.isNaN(spendDate.getTime())) return {success:false,message:"Enter a valid date."};
  await prisma.marketingSpend.create({data:{shop:session.shop,channel,campaign:campaign||null,amount,spendDate,notes:notes||null}});
  return {success:true,message:"Marketing spend saved."};
};
function money(v:number,currency:string){return new Intl.NumberFormat("en-US",{style:"currency",currency,maximumFractionDigits:2}).format(v);}
export default function MarketingAnalytics(){
 const d=useLoaderData<typeof loader>(); const result=useActionData<typeof action>(); const total=d.spend.reduce((s,e)=>s+e.amount,0); const blendedMer=total>0?d.sales/total:null; const blendedCac=d.newCustomers>0?total/d.newCustomers:null; const grouped=new Map<string,number>(); for(const e of d.spend) grouped.set(e.channel,(grouped.get(e.channel)??0)+e.amount);
 // Currency is not converted: expenses are expected in the Shopify shop currency.
 const currency=d.currency;
 return <s-page heading="Marketing analytics">
  <s-section><s-paragraph>Record advertising and partner spend by channel. The current version reports total and channel-level spend. It also estimates blended marketing efficiency (Shopify sales divided by recorded spend) and blended acquisition cost (recorded spend divided by identified first-time buyers). These are store-wide estimates, not campaign-attributed ROAS or true channel CAC.</s-paragraph><s-stack direction="inline" gap="small"><s-button href="/app/marketing?range=30" variant={d.days===30?"primary":"secondary"}>30 days</s-button><s-button href="/app/marketing?range=90" variant={d.days===90?"primary":"secondary"}>90 days</s-button><s-button href="/app/marketing?range=365" variant={d.days===365?"primary":"secondary"}>12 months</s-button></s-stack></s-section>
  {result&&<s-section><s-banner tone={result.success?"success":"critical"}>{result.message}</s-banner></s-section>}
  <s-grid gridTemplateColumns="repeat(2, minmax(0, 1fr))" gap="base"><s-grid-item><s-section heading="Recorded marketing spend"><s-heading>{money(total,currency)}</s-heading><s-text>{d.spend.length} entries · last {d.days} days</s-text></s-section></s-grid-item><s-grid-item><s-section heading="Channels recorded"><s-heading>{grouped.size}</s-heading></s-section></s-grid-item><s-grid-item><s-section heading="Blended marketing efficiency"><s-heading>{blendedMer===null?"—":`${blendedMer.toFixed(2)}x`}</s-heading><s-text>Shopify sales ÷ recorded spend; not attributed ROAS</s-text></s-section></s-grid-item><s-grid-item><s-section heading="Blended acquisition cost"><s-heading>{blendedCac===null?"—":money(blendedCac,currency)}</s-heading><s-text>Recorded spend ÷ first-time buyers</s-text></s-section></s-grid-item></s-grid>
  <s-section heading="Add marketing spend"><Form method="post"><input type="hidden" name="intent" value="create"/><s-stack direction="block" gap="base"><s-select label="Channel" name="channel" required>{channels.map(c=><s-option key={c} value={c}>{c}</s-option>)}</s-select><s-text-field label="Campaign name (optional)" name="campaign"/><s-number-field label={`Spend amount (${currency})`} name="amount" min={0.01} step="0.01" required/><s-date-field label="Spend date" name="spendDate"/><s-text-field label="Notes (optional)" name="notes"/><s-button variant="primary" type="submit">Save marketing spend</s-button></s-stack></Form></s-section>
  <s-section heading="Sales context"><s-heading>{money(d.sales,d.currency)}</s-heading><s-text>{d.loadedOrders} Shopify orders · {d.newCustomers} first-time buyers identified in this period</s-text>{d.capped&&<s-banner tone="warning">The sales calculation reached the 10,000-order safety limit and may be incomplete.</s-banner>}</s-section>
  <s-section heading="Spend by channel">{grouped.size===0?<s-paragraph>No marketing spend recorded for this period.</s-paragraph>:<s-table><s-table-header-row><s-table-header listSlot="primary">Channel</s-table-header><s-table-header>Spend</s-table-header></s-table-header-row><s-table-body>{[...grouped.entries()].map(([channel,amount])=><s-table-row key={channel}><s-table-cell>{channel}</s-table-cell><s-table-cell>{money(amount,currency)}</s-table-cell></s-table-row>)}</s-table-body></s-table>}</s-section>
  <s-section heading="Spend entries">{d.spend.length===0?<s-paragraph>Your entries will appear here.</s-paragraph>:<s-table><s-table-header-row><s-table-header listSlot="primary">Date / campaign</s-table-header><s-table-header>Channel</s-table-header><s-table-header>Amount</s-table-header><s-table-header>Action</s-table-header></s-table-header-row><s-table-body>{d.spend.map(e=><s-table-row key={e.id}><s-table-cell>{e.spendDate.toLocaleDateString()}{e.campaign?` · ${e.campaign}`:""}</s-table-cell><s-table-cell>{e.channel}</s-table-cell><s-table-cell>{money(e.amount,currency)}</s-table-cell><s-table-cell><Form method="post"><input type="hidden" name="intent" value="delete"/><input type="hidden" name="id" value={e.id}/><s-button variant="tertiary" tone="critical" type="submit">Delete</s-button></Form></s-table-cell></s-table-row>)}</s-table-body></s-table>}</s-section>
  <s-section slot="aside" heading="Integration status"><s-banner tone="warning" heading="Ad accounts not connected">Meta, Google and TikTok OAuth/API connections are not configured. Until then, enter spend manually. No campaign ROAS or attribution is fabricated.</s-banner><s-paragraph>All records are isolated by connected Shopify store. Enter amounts in your Shopify store currency. Enter amounts in the connected Shopify store currency; currency is read from the Shopify shop record.</s-paragraph></s-section>
 </s-page>
}
export const headers: HeadersFunction=(args)=>boundary.headers(args);
