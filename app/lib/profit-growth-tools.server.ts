export type LandedCostLine={supplier:string;reference:string;currency:string;sku?:string|null;title:string;quantity:number;unitCost:number;freight:number;duties:number;otherCosts:number;orderSubtotal:number};
export function calculateLandedUnitCost(x:LandedCostLine){
 const v=[x.quantity,x.unitCost,x.freight,x.duties,x.otherCosts,x.orderSubtotal];
 if(v.some(n=>!Number.isFinite(n))||x.quantity<=0||x.unitCost<0||x.freight<0||x.duties<0||x.otherCosts<0||x.orderSubtotal<0)throw Error("Landed-cost inputs are invalid.");
 const share=x.orderSubtotal>0?x.quantity*x.unitCost/x.orderSubtotal:0, charges=(x.freight+x.duties+x.otherCosts)*share;
 return {...x,allocatedLandedCharges:charges,totalLandedCost:x.quantity*x.unitCost+charges,landedUnitCost:x.unitCost+charges/x.quantity};
}
export function compareSupplierCosts(lines:LandedCostLine[]){
 const m=new Map<string,any>();
 for(const x of lines){if(!x.sku||!x.supplier.trim()||!x.currency.trim())continue;const c=calculateLandedUnitCost(x),k=[x.sku.toLowerCase(),x.currency.toUpperCase(),x.supplier.toLowerCase()].join("|"),v=m.get(k)??{supplier:x.supplier,sku:x.sku,title:x.title,currency:x.currency.toUpperCase(),samples:0,totalQuantity:0,totalLanded:0};
 v.samples++;v.totalQuantity+=x.quantity;v.totalLanded+=c.totalLandedCost;v.weightedAverageLandedUnitCost=v.totalLanded/v.totalQuantity;m.set(k,v);}
 return [...m.values()].sort((a,b)=>a.sku.localeCompare(b.sku)||a.weightedAverageLandedUnitCost-b.weightedAverageLandedUnitCost);
}
export function recommendProfitFirstAdBudget(x:{revenue:number;cogs:number;shippingFees:number;paymentFees:number;otherOperatingExpenses:number;currentAdSpend:number;targetProfitMarginPercent:number}){
 const v=Object.values(x);if(v.some(n=>!Number.isFinite(n))||x.revenue<0||x.cogs<0||x.shippingFees<0||x.paymentFees<0||x.otherOperatingExpenses<0||x.currentAdSpend<0||x.targetProfitMarginPercent<0||x.targetProfitMarginPercent>=100)throw Error("Advertising budget inputs are invalid.");
 const pre=x.revenue-x.cogs-x.shippingFees-x.paymentFees-x.otherOperatingExpenses, reserve=x.revenue*x.targetProfitMarginPercent/100, max=Math.max(0,pre-reserve), margin=x.revenue>0?pre/x.revenue:0;
 return {preAdContribution:pre,targetProfitReserve:reserve,maximumAffordableAdSpend:max,currentAdSpend:x.currentAdSpend,suggestedBudgetChange:max-x.currentAdSpend,breakEvenRoas:margin>0?1/margin:null,status:x.currentAdSpend>max?"reduce" as const:"within_limit" as const,caveat:"Blended store-level guardrail only. Inputs must cover the same period and currency; this is not campaign incrementality and does not change budgets."};
}
export function simulateMarketExpansion(x:{sellingPrice:number;discountPercent:number;landedUnitCost:number;fulfillmentCost:number;paymentFeePercent:number;returnRatePercent:number;importDutyPercent:number;nonRecoverableTaxPercent:number;fxBufferPercent:number;targetProfitMarginPercent:number}){
 const v=Object.values(x);if(v.some(n=>!Number.isFinite(n))||x.sellingPrice<=0||x.landedUnitCost<0||x.fulfillmentCost<0||[x.discountPercent,x.paymentFeePercent,x.returnRatePercent,x.importDutyPercent,x.nonRecoverableTaxPercent,x.fxBufferPercent,x.targetProfitMarginPercent].some(n=>n<0||n>100))throw Error("Market expansion assumptions are invalid.");
 const realizedPrice=x.sellingPrice*(1-x.discountPercent/100),expectedCollectedRevenue=realizedPrice*(1-x.returnRatePercent/100),duties=x.landedUnitCost*x.importDutyPercent/100,paymentFees=expectedCollectedRevenue*x.paymentFeePercent/100,nonRecoverableTaxes=expectedCollectedRevenue*x.nonRecoverableTaxPercent/100,fxBuffer=expectedCollectedRevenue*x.fxBufferPercent/100,expectedContribution=expectedCollectedRevenue-x.landedUnitCost-duties-x.fulfillmentCost-paymentFees-nonRecoverableTaxes-fxBuffer,marginPercent=expectedCollectedRevenue>0?expectedContribution/expectedCollectedRevenue*100:0;
 return {realizedPrice,expectedCollectedRevenue,duties,paymentFees,nonRecoverableTaxes,fxBuffer,expectedContribution,marginPercent,breakEvenRoas:expectedContribution+paymentFees>0?expectedCollectedRevenue/(expectedContribution+paymentFees):null,meetsTarget:marginPercent>=x.targetProfitMarginPercent,targetProfitMarginPercent:x.targetProfitMarginPercent,caveat:"Scenario only. Supply local duty, non-recoverable tax, payment, returns and fulfillment assumptions. No live FX or tax data is fetched."};
}
