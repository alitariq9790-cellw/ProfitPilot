import assert from "node:assert/strict";
import { parseCsvRows, parseStrictIsoDate } from "../app/lib/csv-import.server.ts";

assert.deepEqual(parseCsvRows('id,amount,description\n1,12.50,"Parcel, express"\n2,8.25,"Box ""large"""'), [
  ["id", "amount", "description"],
  ["1", "12.50", "Parcel, express"],
  ["2", "8.25", 'Box "large"'],
]);
assert.throws(() => parseCsvRows('id,amount\n1,"12.50'), /unterminated quoted field/);
assert.throws(() => parseCsvRows('id,amount\n1,12"50'), /quote in an unquoted field/);
assert.throws(() => parseCsvRows("a,b\n1,2", { maxRows: 1 }), /maximum row limit/);
assert.throws(() => parseCsvRows("x".repeat(20), { maxBytes: 10 }), /5 MB import limit/);
assert.equal(parseStrictIsoDate("2026-02-30"), null);
assert.equal(parseStrictIsoDate("2026-02-28")?.toISOString(), "2026-02-28T00:00:00.000Z");
assert.equal(parseStrictIsoDate("not-a-date"), null);

console.log("CSV import validation regression tests passed.");
