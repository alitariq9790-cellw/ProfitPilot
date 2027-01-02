export function summarizeSupplierReliability(rows: Array<{id:string;orders:number;delivered:number;late:number;events:number;severe:number}>) {
 return rows.map(row=>({id:row.id,score:row.orders?Math.max(0,Math.round(100-(row.late/Math.max(1,row.delivered))*45-(row.severe/Math.max(1,row.orders))*25-(row.events/Math.max(1,row.orders))*5)):null}));
}
export function summarizeInventoryCash(rows:Array<{quantity:number;unitCost:number|null;currency:string}>,currency:string){
 const valued=rows.filter(r=>r.unitCost!=null&&Number.isFinite(r.unitCost)&&r.currency===currency);
 return {value:valued.reduce((sum,r)=>sum+r.quantity*(r.unitCost??0),0),missingCostCount:rows.length-valued.length};
}
export function findReconciliationCandidates(bankRows:Array<{id:string;amount:number;currency:string;postedAt:Date}>,payouts:Array<{id:string;receivedAmount:number;currency:string;settlementDate:Date}>){
 return bankRows.flatMap(bank=>payouts.filter(p=>p.currency===bank.currency&&Math.abs(bank.amount-p.receivedAmount)<=Math.max(1,Math.abs(bank.amount)*0.005)&&Math.abs(bank.postedAt.getTime()-p.settlementDate.getTime())<=5*86400000).map(p=>({bankId:bank.id,payoutId:p.id,difference:bank.amount-p.receivedAmount})));
}
export function summarizeChargebackExposure(rows:Array<{amount:number;feeAmount:number;currency:string;status:string}>,currency:string){
 return rows.filter(r=>r.currency===currency&&!["won","lost","closed"].includes(r.status)).reduce((sum,r)=>sum+r.amount+r.feeAmount,0);
}
export function summarizeFulfillmentCosts(rows:Array<{amount:number|null;currency:string;status:string}>,currency:string){
 const valid=rows.filter(r=>r.amount!=null&&r.currency===currency&&["purchased","fulfilled"].includes(r.status));
 return {count:valid.length,cost:valid.reduce((sum,r)=>sum+(r.amount??0),0)};
}
export function summarizeReturnReasons(rows:Array<{reason:string;amount:number;currency:string}>){
 const map=new Map<string,{reason:string;count:number;amount:number;currencies:Set<string>}>();
 for(const row of rows){const key=row.reason.trim().toLowerCase();const item=map.get(key)??{reason:row.reason.trim(),count:0,amount:0,currencies:new Set<string>()};item.count++;if(item.currencies.has(row.currency)||item.currencies.size===0)item.amount+=row.amount;item.currencies.add(row.currency);map.set(key,item);}
 return [...map.values()].map(({currencies,...row})=>({...row,mixedCurrency:currencies.size>1})).sort((a,b)=>b.count-a.count);
}
