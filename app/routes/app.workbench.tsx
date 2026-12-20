import type { ActionFunctionArgs, LoaderFunctionArgs, HeadersFunction } from "react-router";
import { Form, useActionData, useLoaderData } from "react-router";
import { Prisma } from "@prisma/client";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import prisma from "../db.server";

const COHORT_QUERY = `#graphql
 query CohortOrders($after: String, $query: String!) {
  orders(first: 100, after: $after, sortKey: CREATED_AT, query: $query) {
   edges { cursor node { createdAt customer { id } currentTotalPriceSet { shopMoney { amount currencyCode } } } }
   pageInfo { hasNextPage endCursor }
  }
  shop { currencyCode }
 }`;
const REPORTS = {
  shopify_cost_coverage: { name: "Shopify product cost coverage", description: "Captured Shopify order-line costs, units and known COGS by product." },
  marketing_spend_by_channel: { name: "Marketing spend by channel", description: "Merchant-entered marketing spend totals by channel and currency-neutral amount." },
  ad_campaign_performance: { name: "Advertising campaign performance", description: "Synced ad spend, impressions and clicks by campaign and provider." },
} as const;
type ReportKey = keyof typeof REPORTS;
export const loader = async ({ request }: LoaderFunctionArgs) => {
 const { admin, session } = await authenticate.admin(request); const shop = session.shop;
 const [dashboards, savedReports, actions, missingCosts] = await Promise.all([
  prisma.customDashboard.findMany({ where:{shop}, orderBy:{updatedAt:"desc"}, take:20 }),
  prisma.savedSqlReport.findMany({ where:{shop}, orderBy:{updatedAt:"desc"}, take:20 }),
  prisma.aiOperatorAction.findMany({ where:{shop}, orderBy:{createdAt:"desc"}, take:20 }),
  prisma.orderLineCostSnapshot.count({ where:{shop,unitCost:null} }),
 ]);
 const since = new Date(); since.setMonth(since.getMonth()-12); const query = `created_at:>=${since.toISOString()}`;
 const firstByCustomer = new Map<string,string>(); const active = new Map<string,Set<string>>(); let after:string|null=null; let hasNext=true; let count=0; let currency="USD";
 while(hasNext && count<10000){ const res=await admin.graphql(COHORT_QUERY,{variables:{after,query}}); const body=await res.json(); if(body.errors?.length) throw new Error(body.errors.map((e:any)=>e.message).join("; ")); currency=body.data?.shop?.currencyCode||currency; const conn=body.data?.orders; for(const edge of conn?.edges||[]){count++; const id=edge.node.customer?.id; if(!id)continue; const month=new Date(edge.node.createdAt); const key=`${month.getUTCFullYear()}-${String(month.getUTCMonth()+1).padStart(2,"0")}`; const old=firstByCustomer.get(id); if(!old||key<old)firstByCustomer.set(id,key); const set=active.get(id)||new Set<string>();set.add(key);active.set(id,set);} hasNext=Boolean(conn?.pageInfo?.hasNextPage);after=conn?.pageInfo?.endCursor||null; if(!after&&hasNext)break; }
 const cohortSizes=new Map<string,number>(); const retention=new Map<string,Map<number,number>>();
 for(const [id,first] of firstByCustomer){cohortSizes.set(first,(cohortSizes.get(first)||0)+1);const set=active.get(id)||new Set();for(const month of set){const [fy,fm]=first.split("-").map(Number);const [y,m]=month.split("-").map(Number);const idx=(y-fy)*12+(m-fm);if(idx<0||idx>12)continue;const row=retention.get(first)||new Map<number,number>();row.set(idx,(row.get(idx)||0)+1);retention.set(first,row);}}
 const cohorts=[...cohortSizes.entries()].sort((a,b)=>b[0].localeCompare(a[0])).map(([month,size])=>({month,size,periods:[...Array(13)].map((_,i)=>({index:i,customers:retention.get(month)?.get(i)||0,rate:size?(retention.get(month)?.get(i)||0)/size*100:0}))}));
 const suggestions:string[]=[]; if(missingCosts>0)suggestions.push(`${missingCosts.toLocaleString()} Shopify order lines are missing a captured unit cost. Add product costs before treating contribution profit as complete.`); if(!suggestions.length)suggestions.push("Review product contribution and cohort retention weekly. Look for products with declining margin and customer cohorts with falling repeat activity.");
 return {dashboards,savedReports,actions,cohorts,currency,cohortOrders:count,cohortCustomers:firstByCustomer.size,missingCosts,suggestions,reportOptions:Object.entries(REPORTS).map(([value,r])=>({value,label:r.name,description:r.description}))};
};
export const action = async ({request}:ActionFunctionArgs)=>{
 const {session}=await authenticate.admin(request); const shop=session.shop; const form=await request.formData(); const intent=String(form.get("intent")||"");
 if(intent==="create-dashboard"){const name=String(form.get("name")||"").trim().slice(0,80);if(!name)return{ok:false,message:"Enter a dashboard name."};await prisma.customDashboard.create({data:{shop,name,description:"Custom analytics workspace",layout:[{widget:"revenue"},{widget:"profit"},{widget:"orders"}]}});return{ok:true,message:"Dashboard workspace created."};}
 if(intent==="save-report"){const key=String(form.get("reportKey")||"") as ReportKey;if(!(key in REPORTS))return{ok:false,message:"Choose a supported read-only report."};const r=REPORTS[key];await prisma.savedSqlReport.create({data:{shop,name:r.name,description:r.description,queryTemplate:key}});return{ok:true,message:"Read-only report saved."};}
 if(intent==="run-report"){
  const key=String(form.get("reportKey")||""); let rows:any[]=[];
  if(key==="shopify_cost_coverage") rows=await prisma.$queryRaw(Prisma.sql`SELECT "productTitle" AS product, COUNT(*)::int AS order_lines, SUM("quantityAtCapture")::int AS units, SUM(CASE WHEN "unitCost" IS NOT NULL THEN "unitCost" * "quantityAtCapture" ELSE 0 END)::float AS known_cogs, COUNT(*) FILTER (WHERE "unitCost" IS NULL)::int AS missing_cost_lines FROM "OrderLineCostSnapshot" WHERE shop = ${shop} GROUP BY "productTitle" ORDER BY units DESC LIMIT 100`);
  else if(key==="marketing_spend_by_channel") rows=await prisma.$queryRaw(Prisma.sql`SELECT channel, COUNT(*)::int AS entries, SUM(amount)::float AS total_spend FROM "MarketingSpend" WHERE shop = ${shop} GROUP BY channel ORDER BY total_spend DESC LIMIT 100`);
  else if(key==="ad_campaign_performance") rows=await prisma.$queryRaw(Prisma.sql`SELECT provider, "campaignName" AS campaign, currency, SUM(spend)::float AS spend, SUM(COALESCE(impressions,0))::bigint AS impressions, SUM(COALESCE(clicks,0))::bigint AS clicks FROM "AdSpendDaily" WHERE shop = ${shop} GROUP BY provider, "campaignName", currency ORDER BY spend DESC LIMIT 100`);
  else return {ok:false,message:"Unsupported report template."};
  return {ok:true,message:`Report executed safely: ${rows.length} rows returned.`,rows};
 }
 if(intent==="create-ai-action"){const title=String(form.get("title")||"").trim().slice(0,120);const explanation=String(form.get("explanation")||"").trim().slice(0,1000);if(!title||!explanation)return{ok:false,message:"Action title and explanation are required."};await prisma.aiOperatorAction.create({data:{shop,actionType:"review_recommendation",title,explanation,proposedPayload:{source:"merchant_created_review",requiresHumanApproval:true},status:"pending_approval"}});return{ok:true,message:"Recommendation added to the approval queue. No external action was executed."};}
 if(intent==="review-ai-action"){const id=String(form.get("id")||"");const status=String(form.get("status")||"");if(!["approved","rejected"].includes(status))return{ok:false,message:"Invalid review status."};await prisma.aiOperatorAction.updateMany({where:{id,shop,status:"pending_approval"},data:{status,approvedBy:"shop_admin"}});return{ok:true,message:status==="approved"?"Marked approved. This records approval but does not execute an external action yet.":"Recommendation rejected."};}
 return{ok:false,message:"Unknown action."};
};
export default function AnalyticsWorkbench(){
 const d=useLoaderData<typeof loader>();const result=useActionData<typeof action>();
 return <s-page heading="Advanced analytics workbench">
  <s-section><s-banner tone="info" heading="Advanced analytics workspace">Create dashboard workspaces, save governed report templates, review customer cohorts and manage AI recommendations. SQL reports are read-only, tenant-scoped templates; arbitrary SQL execution is intentionally disabled for security.</s-banner>{result&&<s-banner tone={result.ok?"success":"critical"}>{result.message}</s-banner>}</s-section>
  <s-section heading="Customer lifetime value and cohort retention"><s-paragraph>Customer identity is pseudonymous in this calculation. Cohorts are grouped by first observed Shopify order month within this 12-month sample (not guaranteed to be the customer’s true first-ever purchase); retention counts customers with another order in each later calendar month. Results are limited to the latest 10,000 orders.</s-paragraph><s-grid gridTemplateColumns="repeat(2,minmax(0,1fr))" gap="base"><s-grid-item><s-section heading="Identified customers"><s-heading>{d.cohortCustomers.toLocaleString()}</s-heading></s-section></s-grid-item><s-grid-item><s-section heading="Orders evaluated"><s-heading>{d.cohortOrders.toLocaleString()}</s-heading></s-section></s-grid-item></s-grid>{d.cohorts.length===0?<s-paragraph>No identified customer cohorts found in this period.</s-paragraph>:<s-table><s-table-header-row><s-table-header>Cohort</s-table-header><s-table-header>Customers</s-table-header><s-table-header>Month 0</s-table-header><s-table-header>Month 1</s-table-header><s-table-header>Month 2</s-table-header><s-table-header>Month 3</s-table-header><s-table-header>Month 6</s-table-header></s-table-header-row>{d.cohorts.map(c=><s-table-row key={c.month}><s-table-cell>{c.month}</s-table-cell><s-table-cell>{c.size}</s-table-cell>{[0,1,2,3,6].map(i=><s-table-cell key={i}>{c.periods[i].rate.toFixed(1)}%</s-table-cell>)}</s-table-row>)}</s-table>}</s-section>
  <s-section heading="Custom dashboards"><s-paragraph>Start with a saved workspace. Widget layout persistence is enabled; drag-and-drop widget editing is a follow-on UI task.</s-paragraph><Form method="post"><input type="hidden" name="intent" value="create-dashboard"/><s-stack direction="inline" gap="base"><s-text-field name="name" label="Dashboard name" placeholder="Executive overview" required/><s-button submit variant="primary">Create dashboard</s-button></s-stack></Form>{d.dashboards.map(x=><s-section key={x.id} heading={x.name}><s-text>{x.description||"Custom analytics workspace"}</s-text></s-section>)}</s-section>
  <s-section heading="Read-only SQL reporting"><s-paragraph>These Shopify-focused, governed report templates run against this merchant's own rows only. Arbitrary SQL is not accepted, and no write statements are exposed.</s-paragraph><Form method="post"><input type="hidden" name="intent" value="save-report"/><s-stack direction="inline" gap="base"><s-select name="reportKey" label="Report template" required>{d.reportOptions.map(o=><s-option key={o.value} value={o.value}>{o.label}</s-option>)}</s-select><s-button submit>Save report</s-button></s-stack></Form>{d.savedReports.map(r=><s-section key={r.id} heading={r.name}><s-text>{r.description}</s-text><s-badge tone="success">Read-only template</s-badge><Form method="post"><input type="hidden" name="intent" value="run-report"/><input type="hidden" name="reportKey" value={r.queryTemplate}/><s-button submit>Run report</s-button></Form></s-section>)}{result && (result as any).rows && <s-section heading="Report results"><s-paragraph>{JSON.stringify((result as any).rows,null,2)}</s-paragraph></s-section>}</s-section>
  <s-section heading="AI business operator"><s-banner tone="info" heading="Human approval required">The operator can queue recommendations, but no money movement, ad changes, customer messaging or store edits are executed automatically. Connect an AI provider and define approved action adapters before enabling execution.</s-banner>{d.suggestions.map((s,i)=><s-section key={i}><s-paragraph>{s}</s-paragraph><Form method="post"><input type="hidden" name="intent" value="create-ai-action"/><input type="hidden" name="title" value="Review business recommendation"/><input type="hidden" name="explanation" value={s}/><s-button submit>Send to approval queue</s-button></Form></s-section>)}<s-divider/>{d.actions.map(a=><s-section key={a.id} heading={a.title}><s-paragraph>{a.explanation}</s-paragraph><s-badge tone={a.status==="approved"?"success":a.status==="rejected"?"critical":"warning"}>{a.status}</s-badge>{a.status==="pending_approval"&&<Form method="post"><input type="hidden" name="intent" value="review-ai-action"/><input type="hidden" name="id" value={a.id}/><s-stack direction="inline"><button type="submit" name="status" value="approved">Approve record</button><button type="submit" name="status" value="rejected">Reject</button></s-stack></Form>}</s-section>)}</s-section>
 </s-page>;
}
export const headers: HeadersFunction = (args) => boundary.headers(args);
