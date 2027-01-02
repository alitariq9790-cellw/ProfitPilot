import assert from "node:assert/strict";
import { getTikTokPageCount, isValidDailyAdSpendRecord } from "../app/lib/ad-platform-normalization.server.ts";

assert.equal(getTikTokPageCount(0), 1);
assert.equal(getTikTokPageCount(1000), 1);
assert.equal(getTikTokPageCount(1001), 2);
assert.equal(getTikTokPageCount(20000), 20);
assert.throws(() => getTikTokPageCount(100001), /safety limit/);
assert.throws(() => getTikTokPageCount(-1), /metadata is invalid/);
assert.equal(isValidDailyAdSpendRecord({campaignId:"c1",date:"2026-12-01",amount:12,currency:"USD"}), true);
assert.equal(isValidDailyAdSpendRecord({campaignId:"c1",date:"2026-02-30",amount:12,currency:"USD"}), false);
assert.equal(isValidDailyAdSpendRecord({campaignId:"c1",date:"2026-12-01",amount:-1,currency:"USD"}), false);
assert.equal(isValidDailyAdSpendRecord({campaignId:"c1",date:"2026-12-01",amount:12,currency:"US"}), false);
console.log("Ad platform pagination and normalization tests passed.");
