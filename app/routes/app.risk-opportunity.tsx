import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Form, useActionData, useLoaderData } from "react-router";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import prisma from "../db.server";
import { getProfitSnapshot } from "../lib/profit.server";

const money = (value:number,currency:string) => {
  try { return new Intl.NumberFormat("en-US",{style:"currency",currency,maximumFractionDigits:2}).format(value); }
  catch { return value.toFixed(2)+" "+currency; }
};
const clean=(value:FormDataEntryValue|null,max=300)=>String(value??"").trim().slice(0,max);

export const loader=async({request}:LoaderFunctionArgs)=>{
 const {admin,session}=await authenticate.admin(request); const shop=session.shop;
 const [snapshot,inventoryResponse,purchaseOrders,marketing,actions]=await Promise.all([
  getProfitSnapshot(admin,shop,"90"),
  admin.graphql(`#graphql query RiskOpportunityInventory { shop { currencyCode } productVariants(first:250) { edges { node { id sku title inventoryQuantity inventoryItem { tracked unitCost { amount currencyCode } } product { title status } } } pageInfo { hasNextPage endCursor } } }`).then((r:Response)=>r.json()),
  prisma.purchaseOrder.findMany({where:{shop,status:{in:["ordered","partially_received","received"]}},include:{supplier:{select:{name:true}},lines:true},orderBy:{orderedAt:"desc"},take:300}),
  prisma.marketingSpend.findMany({where:{shop,spendDate:{gte:new Date(Date.now()-90*86400000)}},orderBy:{spendDate:"desc"},take:1000}),
  prisma.aiOperatorAction.findMany({where:{shop},orderBy:{createdAt:"desc"},take:20}),
 ]);
 const currency=inventoryResponse?.data?.shop?.currencyCode??snapshot.currency??"USD";
 const edges=inventoryResponse?.data?.productVariants?.edges??[];
 const variants=edges.map((e:any)=>e.node);
 const salesByVariant=new Map<string,any>(snapshot.products.map((p:any)=>[p.id,p]));
 const stockRows=variants.filter((v:any)=>v.inventoryItem?.tracked).map((v:any)=>{
  const sales=salesByVariant.get(v.id); const quantity=Number(v.inventoryQuantity??0);
  const unitCost=Number(v.inventoryItem?.unitCost?.amount);
  const costCurrency=v.inventoryItem?.unitCost?.currencyCode??currency;
  const units=Number(sales?.units??0); const revenue=Number(sales?.revenue??0);
  const daily=units/90; const daysCover=daily>0?quantity/daily:null;
  const inventoryValue=Number.isFinite(unitCost)&&costCurrency===currency?quantity*unitCost:null;
  const status=quantity>0&&units===0?"No recorded sales in 90 days":daysCover!=null&&daysCover>180?"Very slow (180+ days)":daysCover!=null&&daysCover>90?"Slow (90+ days)":null;
  return {id:v.id,title:v.product?.title||v.title||"Untitled product",variant:v.title==="Default Title"?"":v.title,sku:v.sku||"",quantity,units,revenue,unitCost:Number.isFinite(unitCost)?unitCost:null,costCurrency,inventoryValue,daysCover,status};
 });
 const deadStock=stockRows.filter((r:any)=>r.status).sort((a:any,b:any)=>(b.inventoryValue??0)-(a.inventoryValue??0)).slice(0,30);
 const deadStockValue=deadStock.filter((r:any)=>r.inventoryValue!=null).reduce((n:number,r:any)=>n+r.inventoryValue,0);
 const totalInventoryValue=stockRows.filter((r:any)=>r.inventoryValue!=null).reduce((n:number,r:any)=>n+r.inventoryValue,0);
 const topProducts=[...snapshot.products].sort((a:any,b:any)=>b.revenue-a.revenue);
 const totalProductRevenue=topProducts.reduce((n:number,p:any)=>n+p.revenue,0);
 const topProductShare=totalProductRevenue>0?(topProducts[0]?.revenue??0)/totalProductRevenue*100:0;
 const supplierSpend=new Map<string,{name:string;amount:number;currency:string}>();
 for(const po of purchaseOrders){const item=supplierSpend.get(po.supplierId)??{name:po.supplier?.name??"Supplier",amount:0,currency:po.currency};if(item.currency===po.currency)item.amount+=po.subtotal+po.freight+po.duties+po.otherCosts;supplierSpend.set(po.supplierId,item);}
 const supplierRows=[...supplierSpend.values()].sort((a,b)=>b.amount-a.amount);
 const totalSupplierSpend=supplierRows.filter(r=>r.currency===currency).reduce((n,r)=>n+r.amount,0);
 const topSupplierShare=totalSupplierSpend>0?(supplierRows.find(r=>r.currency===currency)?.amount??0)/totalSupplierSpend*100:0;
 const channelSpend=new Map<string,number>();
 for(const row of marketing)channelSpend.set(row.channel,(channelSpend.get(row.channel)??0)+row.amount);
 const totalMarketingSpend=[...channelSpend.values()].reduce((a,b)=>a+b,0);
 const topChannel=[...channelSpend.entries()].sort((a,b)=>b[1]-a[1])[0];
 const risks=[
  ...(topProductShare>=50?[{level:"high",title:"Revenue concentration in one product",detail:`Top product represents ${topProductShare.toFixed(1)}% of product revenue in the last 90 days.`,impact:"Revenue concentration"}]:[]),
  ...(topSupplierShare>=60?[{level:"high",title:"Supplier dependency",detail:`Largest supplier represents ${topSupplierShare.toFixed(1)}% of recorded purchase-order value in the selected currency.`,impact:"Supply continuity"}]:[]),
  ...(topChannel&&totalMarketingSpend>0&&topChannel[1]/totalMarketingSpend>=0.7?[{level:"medium",title:"Marketing channel concentration",detail:`${topChannel[0]} represents ${(topChannel[1]/totalMarketingSpend*100).toFixed(1)}% of manually recorded marketing spend in the last 90 days.`,impact:"Acquisition resilience"}]:[]),
  ...(deadStock.length?[{level:"medium",title:"Cash tied up in slow inventory",detail:`${deadStock.length} variants have no recorded sales in 90 days or more than 90 days of estimated cover. Valued subset: ${money(deadStockValue,currency)}.`,impact:"Inventory cash"}]:[]),
 ];
 return {shop,currency,snapshot,stockRows:stockRows.length,deadStock,deadStockValue,totalInventoryValue,inventoryCapped:Boolean(inventoryResponse?.data?.productVariants?.pageInfo?.hasNextPage),risks,topProductShare,topProduct:topProducts[0]?.title??"Not available",topSupplierShare,supplierName:supplierRows.find(r=>r.currency===currency)?.name??"Not available",topChannel:topChannel?.[0]??"Not available",topChannelShare:totalMarketingSpend>0?(topChannel?.[1]??0)/totalMarketingSpend*100:0,actions};
};

export const action=async({request}:ActionFunctionArgs)=>{
 const {session}=await authenticate.admin(request);const shop=session.shop;const form=await request.formData();
 const intent=clean(form.get("intent"),40);
 if(intent==="create-risk-actions"){
  const [snapshot,existing]=await Promise.all([
   prisma.aiOperatorAction.findMany({where:{shop,status:"pending_approval"},select:{title:true}}),
   prisma.aiOperatorAction.count({where:{shop,status:"pending_approval"}}),
  ]);
  if(existing>=100)return {ok:false,message:"Your approval queue has 100 pending items. Review existing items first."};
  const inventory=await prisma.purchaseOrder.findMany({where:{shop,status:{in:["ordered","partially_received"]}},select:{id:true}});
  const proposals=[
   {actionType:"business_risk_review",title:"Review business concentration risks",explanation:"Review product, supplier and channel dependencies before making growth or purchasing commitments.",proposedPayload:{source:"risk_opportunity_engine",requiresHumanReview:true}},
   {actionType:"dead_stock_recovery_review",title:"Create a dead-stock recovery plan",explanation:"Review slow-moving inventory and consider controlled markdowns, bundles or supplier returns. No price or inventory changes have been made.",proposedPayload:{source:"risk_opportunity_engine",requiresHumanReview:true}},
   {actionType:"pricing_scenario_review",title:"Review smart pricing scenarios",explanation:"Test price changes against multiple demand-elasticity assumptions before changing live product prices.",proposedPayload:{source:"risk_opportunity_engine",requiresHumanReview:true}},
  ].filter(p=>!snapshot.some((s:any)=>s.title===p.title));
  if(!proposals.length)return {ok:true,message:"These review items are already in your approval queue."};
  await prisma.aiOperatorAction.createMany({data:proposals.map(p=>({...p,shop,status:"pending_approval"}))});
  return {ok:true,message:`${proposals.length} review proposal(s) added to the approval queue. Nothing was executed in Shopify.`};
 }
 return {ok:false,message:"Unsupported action."};
};

export default function RiskOpportunityEngine(){
 const d=useLoaderData<typeof loader>();const result=useActionData<typeof action>();
 const productRevenue=d.snapshot.revenue??0;const cogs=d.snapshot.cogs??0;
 const baseProfit=productRevenue-cogs-(d.snapshot.adSpend??0);
 const totalUnits=d.snapshot.products.reduce((sum:number,p:any)=>sum+Number(p.units??0),0);
 const scenarios=[-5,0,5,10,15].map(change=>{
  const priceFactor=1+change/100;
  const elasticity=-1.0;
  const unitFactor=Math.pow(priceFactor,elasticity);
  const revenue=productRevenue*priceFactor*unitFactor;
  const variableCost=cogs*unitFactor;
  const contribution=revenue-variableCost-(d.snapshot.adSpend??0);
  return {change,unitFactor,revenue,contribution,delta:contribution-baseProfit};
 });
 return <s-page heading="Risk & Opportunity Engine">
  <s-section><s-paragraph>One workspace for business concentration, pricing sensitivity, slow inventory and AI-assisted decisions. Uses the latest 90 days of Shopify and recorded operating data. Estimates are not guarantees.</s-paragraph><s-stack direction="inline" gap="base"><s-badge tone="success">Shopify connected</s-badge><s-text color="subdued">{d.shop} · {d.currency}</s-text></s-stack></s-section>
  <s-section heading="Business Risk Early Warning">
   <s-grid gridTemplateColumns="repeat(3,minmax(0,1fr))" gap="base">
    <s-grid-item><s-box border="base" padding="base" borderRadius="base"><s-text color="subdued">Top product revenue share</s-text><s-heading>{d.topProductShare.toFixed(1)}%</s-heading><s-text>{d.topProduct}</s-text></s-box></s-grid-item>
    <s-grid-item><s-box border="base" padding="base" borderRadius="base"><s-text color="subdued">Largest supplier PO share</s-text><s-heading>{d.topSupplierShare.toFixed(1)}%</s-heading><s-text>{d.supplierName}</s-text></s-box></s-grid-item>
    <s-grid-item><s-box border="base" padding="base" borderRadius="base"><s-text color="subdued">Top recorded marketing channel</s-text><s-heading>{d.topChannelShare.toFixed(1)}%</s-heading><s-text>{d.topChannel}</s-text></s-box></s-grid-item>
   </s-grid>
   {d.risks.length?<s-table><s-table-header-row><s-table-header>Risk</s-table-header><s-table-header>Signal</s-table-header><s-table-header>Priority</s-table-header></s-table-header-row><s-table-body>{d.risks.map((r:any,i:number)=><s-table-row key={i}><s-table-cell><s-text>{r.title}</s-text><s-text color="subdued">{r.impact}</s-text></s-table-cell><s-table-cell>{r.detail}</s-table-cell><s-table-cell><s-badge tone={r.level==="high"?"critical":"warning"}>{r.level}</s-badge></s-table-cell></s-table-row>)}</s-table-body></s-table>:<s-banner tone="success">No concentration threshold was breached in the available records. Missing or incomplete data can hide risks.</s-banner>}
   <s-text color="subdued">Supplier concentration uses recorded purchase-order totals; channel concentration uses manually recorded marketing spend only. Product concentration uses net product revenue from the selected period.</s-text>
  </s-section>
  <s-section heading="Smart Pricing Intelligence">
   <s-paragraph>Illustrative price sensitivity using last-90-day revenue and known product costs. Baseline assumes unit demand is unchanged. Scenario rows apply a constant demand elasticity of −1.0; real elasticity must be measured from experiments or sufficient price history.</s-paragraph>
   <s-table><s-table-header-row><s-table-header>Price change</s-table-header><s-table-header>Estimated units</s-table-header><s-table-header>Revenue</s-table-header><s-table-header>Contribution after ad spend</s-table-header><s-table-header>Change vs baseline</s-table-header></s-table-header-row><s-table-body>{scenarios.map((s:any)=><s-table-row key={s.change}><s-table-cell>{s.change>0?"+":""}{s.change}%</s-table-cell><s-table-cell>{(totalUnits*s.unitFactor).toFixed(0)} units</s-table-cell><s-table-cell>{money(s.revenue,d.currency)}</s-table-cell><s-table-cell>{money(s.contribution,d.currency)}</s-table-cell><s-table-cell>{money(s.delta,d.currency)}</s-table-cell></s-table-row>)}</s-table-body></s-table>
   <s-banner tone="info">This simplified model assumes identical elasticity across products and holds ad spend fixed. It is a scenario tool, not a live price recommendation; taxes, fees, refunds, stock constraints and unrecorded costs may change outcomes.</s-banner>
  </s-section>
  <s-section heading="Dead Stock Recovery">
   <s-grid gridTemplateColumns="repeat(3,minmax(0,1fr))" gap="base">
    <s-grid-item><s-box border="base" padding="base" borderRadius="base"><s-text color="subdued">Tracked variants scanned</s-text><s-heading>{d.stockRows}</s-heading></s-box></s-grid-item>
    <s-grid-item><s-box border="base" padding="base" borderRadius="base"><s-text color="subdued">Slow / no-sales variants</s-text><s-heading>{d.deadStock.length}</s-heading></s-box></s-grid-item>
    <s-grid-item><s-box border="base" padding="base" borderRadius="base"><s-text color="subdued">Valued slow stock</s-text><s-heading>{money(d.deadStockValue,d.currency)}</s-heading></s-box></s-grid-item>
   </s-grid>
   {d.inventoryCapped&&<s-banner tone="warning">Shopify returned more than 250 variants. This scan is incomplete; use Inventory Intelligence for the full paginated scan.</s-banner>}
   {d.deadStock.length?<s-table><s-table-header-row><s-table-header>Product / variant</s-table-header><s-table-header>SKU</s-table-header><s-table-header>Stock</s-table-header><s-table-header>90-day sales</s-table-header><s-table-header>Days cover</s-table-header><s-table-header>Stock value</s-table-header><s-table-header>Signal</s-table-header></s-table-header-row><s-table-body>{d.deadStock.map((r:any)=><s-table-row key={r.id}><s-table-cell>{r.title} {r.variant}</s-table-cell><s-table-cell>{r.sku||"—"}</s-table-cell><s-table-cell>{r.quantity}</s-table-cell><s-table-cell>{r.units}</s-table-cell><s-table-cell>{r.daysCover==null?"No recorded sales":r.daysCover.toFixed(0)}</s-table-cell><s-table-cell>{r.inventoryValue==null?"Cost missing":money(r.inventoryValue,d.currency)}</s-table-cell><s-table-cell>{r.status}</s-table-cell></s-table-row>)}</s-table-body></s-table>:<s-banner tone="success">No slow-stock threshold was met in the available Shopify inventory.</s-banner>}
   <s-paragraph>Recovery options to review: targeted markdown, product bundles, merchandising changes, supplier return or purchase-order pause. ProfitPilot does not automatically change prices or inventory.</s-paragraph>
   <s-stack direction="inline" gap="base"><s-button href="/app/inventory">Open inventory forecasting</s-button><s-button href="/app/operations">Open purchase orders</s-button></s-stack>
  </s-section>
  <s-section heading="ProfitPilot Autonomous Manager">
   <s-paragraph>The manager consolidates the risk signals above into review items. It creates decision records only; approval is explicit and no Shopify price, stock, campaign or supplier action is executed from this page.</s-paragraph>
   <Form method="post"><input type="hidden" name="intent" value="create-risk-actions"/><s-button variant="primary" type="submit">Generate review proposals</s-button></Form>
   {result?.message&&<s-banner tone={result.ok?"success":"warning"}>{result.message}</s-banner>}
   {d.actions.length?<s-table><s-table-header-row><s-table-header>Decision</s-table-header><s-table-header>Status</s-table-header><s-table-header>Created</s-table-header></s-table-header-row><s-table-body>{d.actions.map((a:any)=><s-table-row key={a.id}><s-table-cell><s-text>{a.title}</s-text><s-text color="subdued">{a.explanation}</s-text></s-table-cell><s-table-cell>{a.status.replaceAll("_"," ")}</s-table-cell><s-table-cell>{new Date(a.createdAt).toLocaleDateString()}</s-table-cell></s-table-row>)}</s-table-body></s-table>:<s-banner tone="info">No AI decision records yet. Generate proposals to start a review queue.</s-banner>}
   <s-button href="/app/autopilot">Open full Autopilot approvals and execution controls</s-button>
  </s-section>
 </s-page>;
}
export const headers:HeadersFunction=(args)=>boundary.headers(args);
