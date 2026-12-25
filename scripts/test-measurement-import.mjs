import assert from "node:assert/strict";
import { parseHistoricalMeasurementCsvs } from "../app/lib/measurement-import.server.ts";

const orders = [
  "Name,Created at,Total,Refunded Amount,Currency,Shipping Country,Shipping Province",
  "1001,2025-01-01,100,10,USD,US,CA",
  "1002,2025-06-01,200,0,USD,US,NY",
  "1003,2025-12-01,50,0,USD,CA,ON",
].join("\n");
const meta = "Day,Amount spent,Currency\n2025-01-01,20,USD\n2025-06-01,30,USD\n2025-12-01,40,USD";
const google = "Date,Cost,Currency\n2025-01-01,10,USD\n2025-06-01,15,USD\n2025-12-01,20,USD";
const result = parseHistoricalMeasurementCsvs({ ordersCsv: orders, metaCsv: meta, googleCsv: google });
assert.equal(result.orderCount, 3);
assert.equal(result.currency, "USD");
assert.equal(result.dailyOrders.find((row) => row.date === "2025-01-01").revenue, 90);
assert.equal(result.dailySpend.find((row) => row.channel === "Meta").spend, 20);
assert.ok(!result.warnings.some((warning) => warning.includes("less than 11 months")));
const shortOrders = orders.split("\n").slice(0, 3).join("\n");
const shortResult = parseHistoricalMeasurementCsvs({ ordersCsv: shortOrders, metaCsv: meta, googleCsv: google });
assert.ok(shortResult.warnings.some((warning) => warning.includes("less than 11 months")));
assert.throws(() => parseHistoricalMeasurementCsvs({ ordersCsv: orders.replace("100,10", "100,120"), metaCsv: meta, googleCsv: google }), /Refund exceeds/);
assert.throws(() => parseHistoricalMeasurementCsvs({ ordersCsv: orders, metaCsv: meta.replace("20,USD", "20,EUR"), googleCsv: google }), /does not match Shopify currency/);
const duplicated = orders + "\n1001,2025-01-01,100,10,USD,US,CA";
const duplicateResult = parseHistoricalMeasurementCsvs({ ordersCsv: duplicated, metaCsv: meta, googleCsv: google });
assert.equal(duplicateResult.orderCount, 3);
assert.ok(duplicateResult.warnings.some((warning) => warning.includes("deduplicated")));
const conflicting = orders + "\n1001,2025-01-02,100,10,USD,US,CA";
assert.throws(() => parseHistoricalMeasurementCsvs({ ordersCsv: conflicting, metaCsv: meta, googleCsv: google }), /Conflicting duplicate/);
console.log("Historical Shopify, Meta and Google CSV import tests passed.");
