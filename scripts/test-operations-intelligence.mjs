import assert from "node:assert/strict";
import { summarizeSupplierReliability, summarizeInventoryCash, findReconciliationCandidates, summarizeChargebackExposure, summarizeFulfillmentCosts, summarizeReturnReasons } from "../app/lib/operations-intelligence.server.ts";

const supplier=summarizeSupplierReliability([{id:"s1",orders:4,delivered:3,late:1,events:2,severe:1},{id:"s2",orders:0,delivered:0,late:0,events:0,severe:0}]);
assert.equal(supplier[0].score,Math.max(0,Math.round(100-(1/3)*45-(1/4)*25-(2/4)*5)));
assert.equal(supplier[1].score,null);
const inventory=summarizeInventoryCash([{quantity:10,unitCost:5,currency:"USD"},{quantity:4,unitCost:null,currency:"USD"},{quantity:3,unitCost:9,currency:"EUR"}],"USD");
assert.equal(inventory.value,50);assert.equal(inventory.missingCostCount,2);
const matches=findReconciliationCandidates([{id:"b",amount:100,currency:"USD",postedAt:new Date("2026-01-01")}],[{id:"p",receivedAmount:100.2,currency:"USD",settlementDate:new Date("2026-01-02")}]);
assert.equal(matches.length,1);
assert.equal(findReconciliationCandidates([{id:"b",amount:100,currency:"USD",postedAt:new Date()}],[{id:"p",receivedAmount:100,currency:"EUR",settlementDate:new Date()}]).length,0);
assert.equal(summarizeChargebackExposure([{amount:100,feeAmount:10,currency:"USD",status:"needs_evidence"},{amount:20,feeAmount:2,currency:"USD",status:"won"}],"USD"),110);
assert.equal(summarizeFulfillmentCosts([{amount:5,currency:"USD",status:"purchased"},{amount:7,currency:"EUR",status:"fulfilled"}],"USD").cost,5);
assert.equal(summarizeReturnReasons([{reason:"Damaged",amount:10,currency:"USD"},{reason:"damaged",amount:5,currency:"USD"}])[0].count,2);
console.log("Operations intelligence regression tests passed.");
