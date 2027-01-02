import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Form, useActionData, useLoaderData } from "react-router";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import prisma from "../db.server";

const clean=(v:FormDataEntryValue|null,max=300)=>String(v??"").trim().slice(0,max);
const money=(v:number,c:string)=>{try{return new Intl.NumberFormat("en-US",{style:"currency",currency:c,maximumFractionDigits:2}).format(v)}catch{return v.toFixed(2)+" "+c}};
const dateValue=(v:string)=>{const d=new Date(v);return Number.isFinite(d.getTime())?d:null};

export const loader=async({request}:LoaderFunctionArgs)=>{
 const {admin,session}=await authenticate.admin(request);const shop=session.shop;
 const [suppliers,purchaseOrders,bankRows,payouts,returns,events,chargebacks,shipments,shippingExpenses,inventoryFirstPage]=await Promise.all([
  prisma.supplier.findMany({where:{shop},include:{purchaseOrders:{include:{lines:true,receipts:true},orderBy:{orderedAt:"desc"},take:100}} ,orderBy:{name:"asc"},take:200}),
  prisma.purchaseOrder.findMany({where:{shop},include:{supplier:{select:{name:true}},lines:true,receipts:true},orderBy:{orderedAt:"desc"},take:300}),
  prisma.bankTransaction.findMany({where:{shop},orderBy:{postedAt:"desc"},take:500}),
  prisma.settlementRecord.findMany({where:{shop},orderBy:{settlementDate:"desc"},take:500}),
  prisma.returnIntelligenceCase.findMany({where:{shop},orderBy:{occurredAt:"desc"},take:300}),
  prisma.supplierPerformanceEvent.findMany({where:{shop},orderBy:{occurredAt:"desc"},take:500}),
  prisma.chargebackCase.findMany({where:{shop},orderBy:{createdAt:"desc"},take:300}),
  prisma.shippingShipment.findMany({where:{shop},orderBy:{createdAt:"desc"},take:500}),
  prisma.expense.findMany({where:{shop,category:"Shipping"},orderBy:{incurredAt:"desc"},take:500}),
  admin.graphql("#graphql query OpsIntelligenceInventory { shop { currencyCode } productVariants(first:250) { edges { node { id sku title inventoryQuantity inventoryItem { tracked unitCost { amount currencyCode } } product { title } } } pageInfo { hasNextPage endCursor } } }").then((r:Response)=>r.json()).catch(()=>null)
 ]);
 let inventoryBody:any=inventoryFirstPage;
 const firstPageInfo=inventoryFirstPage?.data?.productVariants?.pageInfo;
 if(firstPageInfo?.hasNextPage&&firstPageInfo?.endCursor){
  const cursor=JSON.stringify(firstPageInfo.endCursor);
  const secondPage=await admin.graphql(`#graphql query OpsIntelligenceInventoryNext { productVariants(first:250, after: ${cursor}) { edges { node { id sku title inventoryQuantity inventoryItem { tracked unitCost { amount currencyCode } } product { title } } } pageInfo { hasNextPage endCursor } } }`).then((r:Response)=>r.json()).catch(()=>null);
  if(secondPage?.data?.productVariants){
   inventoryBody={...inventoryFirstPage,data:{...inventoryFirstPage.data,productVariants:{...secondPage.data.productVariants,edges:[...(inventoryFirstPage.data.productVariants?.edges??[]),...(secondPage.data.productVariants.edges??[])]}}};
  }
 }
 const currency=inventoryBody?.data?.shop?.currencyCode??"USD";
 const inventory=inventoryBody?.data?.productVariants?.edges?.map((e:any)=>e.node)??[];
 const inventoryRows=inventory.filter((v:any)=>v.inventoryItem?.tracked).map((v:any)=>{
  const cost=Number(v.inventoryItem?.unitCost?.amount);const qty=Number(v.inventoryQuantity??0);const costCurrency=v.inventoryItem?.unitCost?.currencyCode??currency;
  const relevantPO=purchaseOrders.filter((po:any)=>po.currency===costCurrency).flatMap((po:any)=>po.lines.filter((l:any)=>l.variantId===v.id));
  const purchased=relevantPO.reduce((n:number,l:any)=>n+l.quantity,0);
  const received=relevantPO.reduce((n:number,l:any)=>n+l.receivedQuantity,0);
  return {id:v.id,sku:v.sku||"",title:(v.product?.title||v.title),quantity:qty,unitCost:Number.isFinite(cost)?cost:null,currency:costCurrency,value:Number.isFinite(cost)?qty*cost:null,purchased,received};
 });
 const inventoryValue=inventoryRows.filter((r:any)=>r.value!=null&&r.currency===currency).reduce((n:number,r:any)=>n+r.value,0);
 const inventoryValueMissing=inventoryRows.filter((r:any)=>r.value==null||r.currency!==currency).length;
 const bankUnmatched=bankRows.filter((b:any)=>!b.matchedPayoutRef);
 const payoutUnmatched=payouts.filter((p:any)=>p.status!=="matched");
 const candidateMatches=bankUnmatched.flatMap((b:any)=>payoutUnmatched.filter((p:any)=>p.currency===b.currency&&Math.abs(b.amount-p.receivedAmount)<=Math.max(1,Math.abs(b.amount)*0.005)&&Math.abs(b.postedAt.getTime()-p.settlementDate.getTime())<=5*86400000).map((p:any)=>({bank:b,payout:p,difference:b.amount-p.receivedAmount})));
 const supplierStats=suppliers.map((s:any)=>{
  const pos=s.purchaseOrders.filter((po:any)=>["ordered","partially_received","received"].includes(po.status));
  const delivered=pos.filter((po:any)=>po.receipts.length>0);
  const late=delivered.filter((po:any)=>po.expectedAt&&po.receipts.some((r:any)=>r.receivedAt>po.expectedAt));
  const totalEvents=events.filter((e:any)=>e.supplierId===s.id);
  const severe=totalEvents.filter((e:any)=>e.severity==="high"||e.severity==="critical").length;
  const score=pos.length?Math.max(0,Math.round(100-(late.length/Math.max(1,delivered.length))*45-(severe/Math.max(1,pos.length))*25-(totalEvents.length/Math.max(1,pos.length))*5)):null;
  return {id:s.id,name:s.name,currency:s.currency,orders:pos.length,delivered:delivered.length,late:late.length,events:totalEvents.length,severe,score};
 });
 const reasonMap=new Map<string,{count:number,amount:number,currency:string,currencies:Set<string>}>();
 for(const r of returns){const key=r.reason.trim().toLowerCase();const v=reasonMap.get(key)??{count:0,amount:0,currency:r.currency,currencies:new Set<string>()};v.count++;if(v.currencies.has(r.currency)||v.currencies.size===0)v.amount+=r.amount;v.currencies.add(r.currency);reasonMap.set(key,v);}
 const sameCurrencyReturns=returns.filter((r:any)=>r.currency===currency);
 const sameCurrencyChargebacks=chargebacks.filter((c:any)=>c.currency===currency);
 const openChargebacks=sameCurrencyChargebacks.filter((c:any)=>!["won","lost","closed"].includes(c.status));
 const chargebackExposure=openChargebacks.reduce((n:number,c:any)=>n+c.amount+c.feeAmount,0);
 const shipped=shipments.filter((s:any)=>s.status==="purchased"||s.status==="fulfilled"||s.fulfillmentStatus==="fulfilled");
 const shipmentCost=shipped.filter((s:any)=>s.currency===currency&&s.amount!=null).reduce((n:number,s:any)=>n+Number(s.amount),0);
 const shipExceptions=shipments.filter((s:any)=>Boolean(s.lastException)||s.status==="purchase_unknown"||s.status==="void_unknown"||s.refundStatus==="pending");
 const linkedShipExpenses=shippingExpenses.filter((e:any)=>(!e.currencyCode||e.currencyCode===currency)&&Boolean(e.orderId)).reduce((n:number,e:any)=>n+e.amount,0);
 const returnReasons=[...reasonMap.entries()].map(([reason,v])=>({reason,count:v.count,amount:v.amount,currency:v.currency,mixedCurrency:v.currencies.size>1})).sort((a,b)=>b.count-a.count);
 return {currency,inventoryRows:inventoryRows.sort((a:any,b:any)=>(b.value??-1)-(a.value??-1)).slice(0,100),inventoryValue,inventoryValueMissing,inventoryCapped:Boolean(inventoryBody?.data?.productVariants?.pageInfo?.hasNextPage),bankUnmatched,payoutUnmatched,candidateMatches,supplierStats,events,returns,returnReasons,sameCurrencyReturns,chargebacks,openChargebacks,chargebackExposure,shipped:shipped.length,shipmentCost,shipExceptions,linkedShipExpenses,shipments:shipments.slice(0,100)};
};

export const action=async({request}:ActionFunctionArgs)=>{
 const {session}=await authenticate.admin(request);const shop=session.shop;const form=await request.formData();const intent=clean(form.get("intent"),40);
 try{
  if(intent==="confirm-payout-match"){
   const bankId=clean(form.get("bankId"),80),payoutId=clean(form.get("payoutId"),80);
   if(!bankId||!payoutId)throw new Error("Choose both a bank transaction and payout.");
   await prisma.$transaction(async(tx:any)=>{
    const bank=await tx.bankTransaction.findFirst({where:{id:bankId,shop}});
    const payout=await tx.settlementRecord.findFirst({where:{id:payoutId,shop}});
    if(!bank||!payout)throw new Error("The selected bank transaction or payout was not found.");
    if(bank.matchedPayoutRef||payout.status==="matched")throw new Error("This bank transaction or payout has already been matched.");
    if(bank.currency!==payout.currency)throw new Error("Currencies must match before reconciliation.");
    const tolerance=Math.max(1,Math.abs(bank.amount)*0.005);
    if(Math.abs(bank.amount-payout.receivedAmount)>tolerance)throw new Error("Amounts differ by more than the allowed 0.5% / 1-unit tolerance.");
    if(Math.abs(bank.postedAt.getTime()-payout.settlementDate.getTime())>5*86400000)throw new Error("Bank posting and payout dates must be within five days.");
    const bankUpdate=await tx.bankTransaction.updateMany({where:{id:bank.id,shop,matchedPayoutRef:null},data:{matchedPayoutRef:payout.externalRef}});
    const payoutUpdate=await tx.settlementRecord.updateMany({where:{id:payout.id,shop,status:{not:"matched"}},data:{status:"matched",notes:("Matched to bank transaction "+bank.externalId).slice(0,500)}});
    if(bankUpdate.count!==1||payoutUpdate.count!==1)throw new Error("A concurrent reconciliation changed one of these records. Refresh and review before retrying.");
   });
   return {ok:true,message:"Payout matched to the bank transaction. Both records were updated atomically."};
  }
  if(intent==="return-case"){
   const externalRef=clean(form.get("externalRef"),120),reason=clean(form.get("reason"),120),resolution=clean(form.get("resolution"),40),currency=clean(form.get("currency"),3).toUpperCase(),amount=Number(form.get("amount")),orderName=clean(form.get("orderName"),80),sku=clean(form.get("sku"),100),notes=clean(form.get("notes"),1000),occurredAt=dateValue(clean(form.get("occurredAt"),40))??new Date();
   if(!externalRef||!reason||!currency.match(/^[A-Z]{3}$/)||!Number.isFinite(amount)||amount<0)throw new Error("Enter a unique return reference, reason, valid amount and currency.");
   await prisma.returnIntelligenceCase.upsert({where:{shop_externalRef:{shop,externalRef}},create:{shop,externalRef,reason,resolution,currency,amount,orderName:orderName||null,sku:sku||null,notes:notes||null,occurredAt},update:{reason,resolution,currency,amount,orderName:orderName||null,sku:sku||null,notes:notes||null,occurredAt}});
   return {ok:true,message:"Return case saved. Reason trends will include it; no refund or customer message was issued."};
  }
  if(intent==="supplier-event"){
   const supplierId=clean(form.get("supplierId"),80),eventType=clean(form.get("eventType"),50),severity=clean(form.get("severity"),20),currency=clean(form.get("currency"),3).toUpperCase(),costImpact=Number(form.get("costImpact")||0),purchaseOrderId=clean(form.get("purchaseOrderId"),80),notes=clean(form.get("notes"),1000);
   const supplier=await prisma.supplier.findFirst({where:{id:supplierId,shop}});
   if(!supplier||!["late_delivery","short_shipment","quality_defect","cost_increase","communication","other"].includes(eventType)||!["low","medium","high","critical"].includes(severity)||!Number.isFinite(costImpact)||costImpact<0||!currency.match(/^[A-Z]{3}$/))throw new Error("Choose a valid supplier, event, severity, currency and non-negative cost impact.");
   if(purchaseOrderId&&!await prisma.purchaseOrder.findFirst({where:{id:purchaseOrderId,shop,supplierId}}))throw new Error("Purchase order does not belong to this supplier.");
   await prisma.supplierPerformanceEvent.create({data:{shop,supplierId,eventType,severity,currency,costImpact,purchaseOrderId:purchaseOrderId||null,notes:notes||null}});
   return {ok:true,message:"Supplier performance event recorded."};
  }
  if(intent==="chargeback"){
   const externalRef=clean(form.get("externalRef"),120),reason=clean(form.get("reason"),120),currency=clean(form.get("currency"),3).toUpperCase(),amount=Number(form.get("amount")),feeAmount=Number(form.get("feeAmount")||0),dueAt=dateValue(clean(form.get("dueAt"),40)),orderName=clean(form.get("orderName"),80),evidenceNotes=clean(form.get("evidenceNotes"),2000);
   if(!externalRef||!reason||!currency.match(/^[A-Z]{3}$/)||!Number.isFinite(amount)||amount<=0||!Number.isFinite(feeAmount)||feeAmount<0)throw new Error("Enter a unique dispute reference, reason, positive amount, valid fees and currency.");
   await prisma.chargebackCase.upsert({where:{shop_externalRef:{shop,externalRef}},create:{shop,externalRef,reason,currency,amount,feeAmount,dueAt,orderName:orderName||null,evidenceNotes:evidenceNotes||null},update:{reason,currency,amount,feeAmount,dueAt,orderName:orderName||null,evidenceNotes:evidenceNotes||null}});
   return {ok:true,message:"Chargeback case saved for tracking. It is not connected to a processor dispute API."};
  }
  if(intent==="chargeback-status"){
   const id=clean(form.get("id"),80),status=clean(form.get("status"),30),outcome=clean(form.get("outcome"),80);
   if(!["needs_evidence","submitted","won","lost","closed"].includes(status))throw new Error("Invalid chargeback status.");
   const result=await prisma.chargebackCase.updateMany({where:{id,shop},data:{status,outcome:outcome||null}});
   if(!result.count)throw new Error("Chargeback case not found.");
   return {ok:true,message:"Chargeback status updated."};
  }
  if(intent==="queue-risk-recommendations"){
   const [recentReturns,recentEvents,openDisputes,exceptions,existing]=await Promise.all([
    prisma.returnIntelligenceCase.findMany({where:{shop,occurredAt:{gte:new Date(Date.now()-90*86400000)}},select:{reason:true},take:500}),
    prisma.supplierPerformanceEvent.findMany({where:{shop,severity:{in:["high","critical"]},occurredAt:{gte:new Date(Date.now()-90*86400000)}},take:100}),
    prisma.chargebackCase.findMany({where:{shop,status:{in:["needs_evidence","submitted"]}},take:100}),
    prisma.shippingShipment.findMany({where:{shop,OR:[{lastException:{not:null}},{status:{in:["purchase_unknown","void_unknown"]}},{refundStatus:"pending"}]},take:100}),
    prisma.aiOperatorAction.findMany({where:{shop,status:"pending_approval"},select:{title:true},take:200})
   ]);
   const counts=new Map<string,number>();for(const row of recentReturns){const key=row.reason.trim().toLowerCase();counts.set(key,(counts.get(key)??0)+1);}
   const candidates:Array<{title:string;explanation:string;actionType:string}>=[];
   for(const [reason,count] of counts)if(count>=3)candidates.push({title:"Investigate repeat return reason: "+reason,explanation:`${count} return cases recorded this quarter cite this reason. Review product quality, listing accuracy, sizing guidance and fulfillment before changing policy.`,actionType:"returns_root_cause_review"});
   for(const event of recentEvents)candidates.push({title:"Review supplier incident: "+event.eventType,explanation:`A ${event.severity} supplier incident was recorded. Review the associated PO, replacement plan and documented cost impact before changing suppliers.`,actionType:"supplier_risk_review"});
   for(const dispute of openDisputes)if(dispute.dueAt&&dispute.dueAt.getTime()<=Date.now()+3*86400000)candidates.push({title:"Prepare chargeback evidence: "+dispute.externalRef,explanation:`Dispute evidence deadline is ${dispute.dueAt.toISOString().slice(0,10)}. Gather order, delivery, customer communication and policy evidence; submit through your payment processor.`,actionType:"chargeback_evidence_review"});
   for(const shipment of exceptions)candidates.push({title:"Resolve fulfillment exception: "+(shipment.orderName||shipment.trackingCode||shipment.id),explanation:shipment.lastException||"Shipment has an uncertain purchase, refund or tracking state. Check the carrier record before retrying or refunding.",actionType:"fulfillment_exception_review"});
   const seen=new Set(existing.map(x=>x.title));const fresh=candidates.filter(x=>!seen.has(x.title));
   if(fresh.length)await prisma.aiOperatorAction.createMany({data:fresh.map(x=>({shop,actionType:x.actionType,title:x.title,explanation:x.explanation,proposedPayload:{source:"operations_risk_rules",requiresHumanApproval:true,externalExecutionEnabled:false},status:"pending_approval"}))});
   return {ok:true,message:fresh.length+" new operations recommendation(s) queued for merchant approval. No external actions were executed."};
  }
  if(intent==="queue-action"){
   const title=clean(form.get("title"),120),explanation=clean(form.get("explanation"),1500),actionType=clean(form.get("actionType"),60);
   if(!title||!explanation)throw new Error("Action title and explanation are required.");
   await prisma.aiOperatorAction.create({data:{shop,actionType:actionType||"operations_review",title,explanation,proposedPayload:{source:"operations_intelligence",requiresHumanApproval:true,externalExecutionEnabled:false},status:"pending_approval"}});
   return {ok:true,message:"Added to Autopilot approval queue. No external change was made."};
  }
  return {ok:false,message:"Unknown operations-intelligence action."};
 }catch(e){return {ok:false,message:e instanceof Error?e.message:"Could not save operations intelligence record."};}
};

export default function OperationsIntelligence(){
 const d=useLoaderData<typeof loader>();const result=useActionData<typeof action>();
 return <s-page heading="Operations & financial control">
  {result&&<s-section><s-banner tone={result.ok?"success":"critical"}>{result.message}</s-banner></s-section>}
  <s-section heading="Financial reconciliation">
   <s-paragraph>Bank statement rows and payout records already imported into Operations are reconciled here. Suggested matches are candidate pairs only; confirm the amounts, date and currency in Operations before marking a payout matched.</s-paragraph>
   <s-grid gridTemplateColumns="repeat(2,minmax(0,1fr))" gap="base"><s-grid-item><s-section heading="Unmatched bank transactions"><s-heading>{d.bankUnmatched.length}</s-heading></s-section></s-grid-item><s-grid-item><s-section heading="Payouts needing review"><s-heading>{d.payoutUnmatched.length}</s-heading></s-section></s-grid-item><s-grid-item><s-section heading="Potential matches"><s-heading>{d.candidateMatches.length}</s-heading></s-section></s-grid-item><s-grid-item><s-section heading="Matched carrier spend"><s-heading>{money(d.linkedShipExpenses,d.currency)}</s-heading></s-section></s-grid-item></s-grid>
   {d.candidateMatches.length>0?<s-table><s-table-header-row><s-table-header>Bank reference</s-table-header><s-table-header>Payout</s-table-header><s-table-header>Bank amount</s-table-header><s-table-header>Payout received</s-table-header><s-table-header>Difference</s-table-header><s-table-header>Confirm</s-table-header></s-table-header-row><s-table-body>{d.candidateMatches.slice(0,30).map((m:any)=><s-table-row key={m.bank.id+":"+m.payout.id}><s-table-cell>{m.bank.externalId}</s-table-cell><s-table-cell>{m.payout.channel} · {m.payout.externalRef}</s-table-cell><s-table-cell>{money(m.bank.amount,m.bank.currency)}</s-table-cell><s-table-cell>{money(m.payout.receivedAmount,m.payout.currency)}</s-table-cell><s-table-cell>{money(m.difference,m.bank.currency)}</s-table-cell><s-table-cell><Form method="post"><input type="hidden" name="intent" value="confirm-payout-match"/><input type="hidden" name="bankId" value={m.bank.id}/><input type="hidden" name="payoutId" value={m.payout.id}/><s-button type="submit" variant="primary">Confirm match</s-button></Form></s-table-cell></s-table-row>)}</s-table-body></s-table>:<s-banner tone="info">No likely matches found in the currently imported records.</s-banner>}
   <s-button href="/app/operations">Open payout and bank import / manual matching</s-button>
  </s-section>
  <s-section heading="Inventory cash intelligence">
   <s-paragraph>Current on-hand inventory × Shopify's current unit cost, in store currency. This is a working-capital estimate, not historical stock aging or accounting valuation. Purchase orders and supplier lead times remain visible in Operations.</s-paragraph>
   <s-heading>{money(d.inventoryValue,d.currency)} estimated on-hand stock cost</s-heading>
   <s-text>{d.inventoryRows.length} tracked variants shown · {d.inventoryValueMissing} missing or foreign-currency costs</s-text>
   {d.inventoryCapped&&<s-banner tone="warning">Shopify returned more than 500 variants. This view is capped at 500, so valuation is incomplete for larger catalogs.</s-banner>}
   <s-table><s-table-header-row><s-table-header>Product / SKU</s-table-header><s-table-header>Units on hand</s-table-header><s-table-header>Unit cost</s-table-header><s-table-header>Cash tied in stock</s-table-header><s-table-header>PO units ordered / received</s-table-header></s-table-header-row><s-table-body>{d.inventoryRows.slice(0,50).map((r:any)=><s-table-row key={r.id}><s-table-cell>{r.title} · {r.sku||"No SKU"}</s-table-cell><s-table-cell>{r.quantity}</s-table-cell><s-table-cell>{r.unitCost==null?"Missing":money(r.unitCost,r.currency)}</s-table-cell><s-table-cell>{r.value==null?"Unavailable":money(r.value,r.currency)}</s-table-cell><s-table-cell>{r.purchased} / {r.received}</s-table-cell></s-table-row>)}</s-table-body></s-table>
  </s-section>
  <s-section heading="Returns prevention intelligence">
   <s-paragraph>Record the reason for each return/refund using a stable external reference. ProfitPilot groups reasons and amounts so merchants can prioritize product, sizing, quality or fulfillment fixes. It does not infer causes or issue refunds.</s-paragraph>
   <s-grid gridTemplateColumns="repeat(2,minmax(0,1fr))" gap="base"><s-grid-item><s-section heading="Tracked cases"><s-heading>{d.sameCurrencyReturns.length}</s-heading></s-section></s-grid-item><s-grid-item><s-section heading="Recorded return amount"><s-heading>{money(d.sameCurrencyReturns.reduce((n:number,r:any)=>n+r.amount,0),d.currency)}</s-heading></s-section></s-grid-item></s-grid>
   <Form method="post"><input type="hidden" name="intent" value="return-case"/><s-grid gridTemplateColumns="repeat(2,minmax(0,1fr))" gap="base"><s-grid-item><s-text-field label="Return / refund reference" name="externalRef" required/></s-grid-item><s-grid-item><s-text-field label="Reason" name="reason" placeholder="Damaged, sizing, not as described..." required/></s-grid-item><s-grid-item><s-text-field label="Order name (optional)" name="orderName"/></s-grid-item><s-grid-item><s-text-field label="SKU (optional)" name="sku"/></s-grid-item><s-grid-item><s-number-field label="Amount" name="amount" min={0} step={0.01} required/></s-grid-item><s-grid-item><s-text-field label="Currency" name="currency" value={d.currency} required/></s-grid-item><s-grid-item><s-select label="Resolution" name="resolution"><s-option value="refund">Refund</s-option><s-option value="exchange">Exchange</s-option><s-option value="replacement">Replacement</s-option><s-option value="store_credit">Store credit</s-option></s-select></s-grid-item><s-grid-item><s-text-field label="Date (ISO)" name="occurredAt" placeholder="2026-12-25"/></s-grid-item></s-grid><s-text-field label="Notes" name="notes"/><s-button type="submit" variant="primary">Save return case</s-button></Form>
   {d.returnReasons.length>0?<s-table><s-table-header-row><s-table-header>Reason</s-table-header><s-table-header>Cases</s-table-header><s-table-header>Amount (same currency only)</s-table-header></s-table-header-row><s-table-body>{d.returnReasons.map((r:any)=><s-table-row key={r.reason}><s-table-cell>{r.reason}</s-table-cell><s-table-cell>{r.count}</s-table-cell><s-table-cell>{!r.mixedCurrency&&r.currency===d.currency?money(r.amount,d.currency):"Multiple currencies not combined"}</s-table-cell></s-table-row>)}</s-table-body></s-table>:<s-banner tone="info">Add return reason records to start identifying repeat issues.</s-banner>}
  </s-section>
  <s-section heading="Supplier reliability">
   <s-paragraph>Delivery reliability is calculated from purchase-order expected dates and recorded receipts. Quality, shortage and cost-change incidents are manually logged; score is a directional internal signal, not a third-party supplier rating.</s-paragraph>
   <Form method="post"><input type="hidden" name="intent" value="supplier-event"/><s-grid gridTemplateColumns="repeat(2,minmax(0,1fr))" gap="base"><s-grid-item><s-select label="Supplier" name="supplierId" required>{d.supplierStats.map((s:any)=><s-option value={s.id}>{s.name}</s-option>)}</s-select></s-grid-item><s-grid-item><s-select label="Event" name="eventType"><s-option value="late_delivery">Late delivery</s-option><s-option value="short_shipment">Short shipment</s-option><s-option value="quality_defect">Quality defect</s-option><s-option value="cost_increase">Cost increase</s-option><s-option value="communication">Communication issue</s-option><s-option value="other">Other</s-option></s-select></s-grid-item><s-grid-item><s-select label="Severity" name="severity"><s-option value="low">Low</s-option><s-option value="medium">Medium</s-option><s-option value="high">High</s-option><s-option value="critical">Critical</s-option></s-select></s-grid-item><s-grid-item><s-number-field label="Estimated cost impact" name="costImpact" min={0} step={0.01} value="0"/></s-grid-item><s-grid-item><s-text-field label="Currency" name="currency" value={d.currency}/></s-grid-item><s-grid-item><s-text-field label="Purchase order ID (optional)" name="purchaseOrderId"/></s-grid-item></s-grid><s-text-field label="Incident notes" name="notes"/><s-button type="submit" variant="primary">Record supplier event</s-button></Form>
   <s-table><s-table-header-row><s-table-header>Supplier</s-table-header><s-table-header>Orders</s-table-header><s-table-header>Receipts</s-table-header><s-table-header>Late</s-table-header><s-table-header>Incidents</s-table-header><s-table-header>Indicative score</s-table-header></s-table-header-row><s-table-body>{d.supplierStats.map((s:any)=><s-table-row key={s.id}><s-table-cell>{s.name}</s-table-cell><s-table-cell>{s.orders}</s-table-cell><s-table-cell>{s.delivered}</s-table-cell><s-table-cell>{s.late}</s-table-cell><s-table-cell>{s.events} ({s.severe} high/critical)</s-table-cell><s-table-cell>{s.score==null?"Not enough history":s.score+"/100"}</s-table-cell></s-table-row>)}</s-table-body></s-table>
  </s-section>
  <s-section heading="Chargeback and dispute intelligence">
   <s-paragraph>Track disputes, fees, evidence deadlines and outcomes in one place. These records are manually imported/entered; no processor dispute API or automatic evidence submission is claimed.</s-paragraph>
   <s-heading>{money(d.chargebackExposure,d.currency)} open exposure including recorded fees</s-heading>
   <Form method="post"><input type="hidden" name="intent" value="chargeback"/><s-grid gridTemplateColumns="repeat(2,minmax(0,1fr))" gap="base"><s-grid-item><s-text-field label="Dispute reference" name="externalRef" required/></s-grid-item><s-grid-item><s-text-field label="Reason" name="reason" required/></s-grid-item><s-grid-item><s-text-field label="Order name" name="orderName"/></s-grid-item><s-grid-item><s-text-field label="Currency" name="currency" value={d.currency}/></s-grid-item><s-grid-item><s-number-field label="Disputed amount" name="amount" min={0.01} step={0.01} required/></s-grid-item><s-grid-item><s-number-field label="Dispute fee" name="feeAmount" min={0} step={0.01} value="0"/></s-grid-item><s-grid-item><s-text-field label="Evidence due date (ISO)" name="dueAt" placeholder="2026-12-30"/></s-grid-item></s-grid><s-text-field label="Evidence checklist / notes" name="evidenceNotes"/><s-button type="submit" variant="primary">Save dispute</s-button></Form>
   {d.chargebacks.length>0?<s-table><s-table-header-row><s-table-header>Reference / order</s-table-header><s-table-header>Reason</s-table-header><s-table-header>Amount + fee</s-table-header><s-table-header>Status</s-table-header><s-table-header>Due</s-table-header><s-table-header>Update</s-table-header></s-table-header-row><s-table-body>{d.chargebacks.map((c:any)=><s-table-row key={c.id}><s-table-cell>{c.externalRef} · {c.orderName||"No order link"}</s-table-cell><s-table-cell>{c.reason}</s-table-cell><s-table-cell>{money(c.amount+c.feeAmount,c.currency)}</s-table-cell><s-table-cell>{c.status}</s-table-cell><s-table-cell>{c.dueAt?new Date(c.dueAt).toLocaleDateString():"—"}</s-table-cell><s-table-cell><Form method="post"><input type="hidden" name="intent" value="chargeback-status"/><input type="hidden" name="id" value={c.id}/><s-select name="status" label="Status" value={c.status}><s-option value="needs_evidence">Needs evidence</s-option><s-option value="submitted">Submitted</s-option><s-option value="won">Won</s-option><s-option value="lost">Lost</s-option><s-option value="closed">Closed</s-option></s-select><s-text-field name="outcome" label="Outcome note"/><s-button type="submit">Update</s-button></Form></s-table-cell></s-table-row>)}</s-table-body></s-table>:<s-banner tone="info">No disputes recorded yet.</s-banner>}
  </s-section>
  <s-section heading="Fulfillment profitability">
   <s-paragraph>Shipping label expense and linked carrier exceptions are measured separately from shipping revenue. True per-order shipping margin requires the Shopify shipping amount and all carrier surcharges; ProfitPilot will not assume the label price equals the customer's shipping payment.</s-paragraph>
   <s-grid gridTemplateColumns="repeat(2,minmax(0,1fr))" gap="base"><s-grid-item><s-section heading="Purchased / fulfilled labels"><s-heading>{d.shipped}</s-heading></s-section></s-grid-item><s-grid-item><s-section heading="Known label cost"><s-heading>{money(d.shipmentCost,d.currency)}</s-heading></s-section></s-grid-item><s-grid-item><s-section heading="Linked shipping expenses"><s-heading>{money(d.linkedShipExpenses,d.currency)}</s-heading></s-section></s-grid-item><s-grid-item><s-section heading="Shipment exceptions"><s-heading>{d.shipExceptions.length}</s-heading></s-section></s-grid-item></s-grid>
   {d.shipments.filter((s:any)=>s.lastException||s.status==="purchase_unknown"||s.refundStatus==="pending").slice(0,20).map((s:any)=><s-banner tone="warning" key={s.id}>{s.orderName||s.trackingCode||s.providerShipmentId}: {s.lastException||s.refundStatus||s.status}</s-banner>)}
   <s-button href="/app/shipping">Open shipping and carrier workflows</s-button>
  </s-section>
  <s-section heading="Approved-action automation">
   <s-paragraph>Recommendations can be sent to the existing Autopilot queue. They remain pending until a merchant reviews them; this page does not change prices, inventory, ads, refunds or customer records.</s-paragraph>
   <Form method="post"><input type="hidden" name="intent" value="queue-risk-recommendations"/><s-button type="submit" variant="primary">Generate risk-based recommendations</s-button></Form>
   <Form method="post"><input type="hidden" name="intent" value="queue-action"/><input type="hidden" name="actionType" value="operations_review"/><s-text-field label="Action title" name="title" required/><s-text-area label="Reason and proposed next step" name="explanation" required/><s-button type="submit" variant="primary">Add to approval queue</s-button></Form>
   <s-button href="/app/autopilot">Review Autopilot approvals</s-button>
  </s-section>
  <s-section slot="aside" heading="Data quality"><s-paragraph>Bank and payout matching suggestions are not auto-confirmed. Inventory value uses current Shopify cost and available stock. Supplier scores depend on recorded receipts and manually logged incidents. Return reason analysis depends on reason data entered by the merchant. Chargeback outcomes are manually tracked. Carrier profitability is partial until shipping revenue and every carrier surcharge are reconciled.</s-paragraph></s-section>
 </s-page>;
}
export const headers:HeadersFunction=(args)=>boundary.headers(args);
