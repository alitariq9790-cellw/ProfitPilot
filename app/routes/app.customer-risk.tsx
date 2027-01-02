import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Form, useActionData, useLoaderData } from "react-router";
import { authenticate } from "../shopify.server";

const QUERY = `#graphql query CustomerRisk($query:String!){orders(first:100,sortKey:CREATED_AT,reverse:true,query:$query){edges{node{id name createdAt tags customer{id displayName numberOfOrders} shippingAddress{address1 city zip countryCodeV2} totalRefundedSet{shopMoney{amount currencyCode}} refunds{createdAt} fulfillments(first:5){displayStatus deliveredAt}}}}}`;
type Order = {id:string;name:string;createdAt:string;tags:string[];customer:{id:string;displayName:string;numberOfOrders:number}|null;shippingAddress:{address1:string;city:string;zip:string;countryCodeV2:string}|null;totalRefundedSet:{shopMoney:{amount:string;currencyCode:string}};refunds:{createdAt:string}[];fulfillments:{displayStatus:string;deliveredAt:string|null}[]};

export const loader = async ({request}:LoaderFunctionArgs) => {
 const {admin,session}=await authenticate.admin(request);
 const since=new Date(Date.now()-60*86400000).toISOString().slice(0,10);
 const res=await admin.graphql(QUERY,{variables:{query:`created_at:>=${since}`}});
 const body=await res.json() as {data?:{orders?:{edges:{node:Order}[]}};errors?:{message:string}[]};
 if(body.errors?.length) throw new Response(body.errors.map(e=>e.message).join("; "),{status:502});
 const orders=body.data?.orders?.edges.map(e=>e.node)??[];
 const addresses=new Map<string,Set<string>>();
 for(const o of orders){if(!o.shippingAddress||!o.customer)continue;const a=o.shippingAddress;const k=[a.address1,a.zip,a.countryCodeV2].join("|").toLowerCase().replace(/\s+/g," ");const set=addresses.get(k)??new Set<string>();set.add(o.customer.id);addresses.set(k,set);}
 const refundedOrdersByCustomer=new Map<string,number>();
 for(const o of orders){if(o.customer&&o.refunds.length)refundedOrdersByCustomer.set(o.customer.id,(refundedOrdersByCustomer.get(o.customer.id)??0)+1);}
 const flagged=orders.map(o=>{
  const a=o.shippingAddress;const k=a?[a.address1,a.zip,a.countryCodeV2].join("|").toLowerCase().replace(/\s+/g," "):"";
  const shared=k?(addresses.get(k)?.size??0):0;
  const deliveredAt=o.fulfillments.map(f=>f.deliveredAt).filter((v):v is string=>Boolean(v)).sort()[0];
  const refund=Number(o.totalRefundedSet.shopMoney.amount)>0;
  const repeatReturns=o.customer?(refundedOrdersByCustomer.get(o.customer.id)??0)>1:false;
  const refundAfterDelivery=Boolean(deliveredAt&&o.refunds.some(r=>new Date(r.createdAt)>=new Date(deliveredAt)));
  const reasons=[...(repeatReturns?["Customer has refunds on multiple orders in the scanned period"]:[]),...(refundAfterDelivery&&refund?["Refund recorded after Shopify delivery timestamp"]:[]),...(shared>1?[`Shipping address appears across ${shared} customer accounts`]:[])];
  return {...o,reasons,shared,reviewed:o.tags.includes("vexomera-reviewed")};
 }).filter(o=>o.reasons.length>0);
 return {orders:flagged,scanned:orders.length,shopSlug:session.shop.replace(".myshopify.com",""),counts:{
  repeat:flagged.filter(o=>o.reasons.some(r=>r.startsWith("Customer has refunds"))).length,
  delivered:flagged.filter(o=>o.reasons.some(r=>r.startsWith("Refund recorded after"))).length,
  address:flagged.filter(o=>o.shared>1).length
 }};
};

export const action=async({request}:ActionFunctionArgs)=>{
 const {admin}=await authenticate.admin(request);const f=await request.formData();const id=String(f.get("orderId")??"");
 if(!id.startsWith("gid://shopify/Order/"))return{ok:false,message:"Invalid order reference."};
 const r=await admin.graphql(`#graphql mutation Review($id:ID!){tagsAdd(id:$id,tags:["vexomera-reviewed"]){userErrors{message}}}`,{variables:{id}});
 const b=await r.json() as {data?:{tagsAdd?:{userErrors:{message:string}[]}}};
 const errors=b.data?.tagsAdd?.userErrors??[];
 return errors.length?{ok:false,message:errors.map(e=>e.message).join("; ")}:{ok:true,message:"Marked reviewed in Shopify. No customer or order status was changed."};
};
const money=(n:string,c:string)=>new Intl.NumberFormat(undefined,{style:"currency",currency:c}).format(Number(n||0));

export default function CustomerRisk(){
 const d=useLoaderData<typeof loader>();const result=useActionData<typeof action>();
 return <s-page heading="Customer risk & returns">
  <s-section>
   <s-banner tone="warning" heading="Human review only">Signals are prompts for human review, not proof of fraud or customer misconduct. Check the underlying order and store policy before taking action.</s-banner>
   {result&&<s-banner tone={result.ok?"success":"critical"}>{result.message}</s-banner>}
   <s-paragraph>Live Shopify signals · last 60 days · {d.scanned} recent orders scanned (up to 100).</s-paragraph>
  </s-section>
  <s-section heading="Patterns requiring review">
   <s-grid gridTemplateColumns="repeat(3,minmax(0,1fr))" gap="base">
    <s-grid-item><s-box border="base" borderRadius="base" padding="base"><s-heading>{d.counts.repeat}</s-heading><s-text>Repeat-return clusters</s-text></s-box></s-grid-item>
    <s-grid-item><s-box border="base" borderRadius="base" padding="base"><s-heading>{d.counts.delivered}</s-heading><s-text>Refund after delivery</s-text></s-box></s-grid-item>
    <s-grid-item><s-box border="base" borderRadius="base" padding="base"><s-heading>{d.counts.address}</s-heading><s-text>Address / order anomalies</s-text></s-box></s-grid-item>
   </s-grid>
   <s-paragraph>Counts are order-level and may overlap. A repeat-return cluster requires multiple refunded orders for the same customer in the scanned period.</s-paragraph>
  </s-section>
  <s-section heading="Order review queue">
   {d.orders.length===0?<s-banner tone="success">No matching signals found in the latest Shopify orders scanned. This does not guarantee all risk has been detected.</s-banner>:<s-table>
    <s-table-header-row><s-table-header listSlot="primary">Order / customer</s-table-header><s-table-header>Refunded</s-table-header><s-table-header>Signals</s-table-header><s-table-header>Status</s-table-header><s-table-header>Action</s-table-header></s-table-header-row>
    <s-table-body>{d.orders.map(o=><s-table-row key={o.id}>
     <s-table-cell><s-link href={`https://admin.shopify.com/store/${d.shopSlug}/orders/${o.id.split("/").pop()}`}>{o.name}</s-link><s-text>{o.customer?.displayName??"Guest checkout"} · {new Date(o.createdAt).toLocaleDateString()}</s-text><s-text>{o.shippingAddress?`${o.shippingAddress.city}, ${o.shippingAddress.countryCodeV2}`:"No shipping address"}</s-text></s-table-cell>
     <s-table-cell>{money(o.totalRefundedSet.shopMoney.amount,o.totalRefundedSet.shopMoney.currencyCode)}</s-table-cell>
     <s-table-cell>{o.reasons.map(r=><s-text key={r}>{r}</s-text>)}</s-table-cell>
     <s-table-cell>{o.reviewed?"Reviewed":"Needs review"}</s-table-cell>
     <s-table-cell>{o.reviewed?"—":<Form method="post"><input type="hidden" name="orderId" value={o.id}/><s-button type="submit" variant="secondary">Mark reviewed</s-button></Form>}</s-table-cell>
    </s-table-row>)}</s-table-body>
   </s-table>}
  </s-section>
  <s-section heading="Signal definitions"><s-paragraph>Repeat-return cluster: more than one refunded order for the same customer within the scanned period. Refund after delivery: a refund timestamp is at or after Shopify’s recorded delivered timestamp. Shared address: the same normalized street, postal code and country occur across multiple customer accounts. These transparent rules can produce false positives.</s-paragraph></s-section>
 </s-page>;
}
