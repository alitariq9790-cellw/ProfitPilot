import assert from "node:assert/strict";
import { normalizeQuickBooksAccount, summarizeQuickBooksAccounts } from "../app/lib/quickbooks-financials.server.ts";

const cash = normalizeQuickBooksAccount({
  Id: "1",
  Name: "Operating bank",
  AccountType: "Bank",
  AccountSubType: "Checking",
  CurrentBalance: "1250.50",
  CurrencyRef: { value: "USD" },
});
assert.ok(cash, "valid bank account should normalize");
assert.equal(cash.reportingClass, "cash");
assert.equal(cash.currentBalance, 1250.5);
assert.equal(normalizeQuickBooksAccount({ Id: "", Name: "Missing id" }), null);
assert.equal(normalizeQuickBooksAccount({ Id: "2", Name: "Sales", AccountType: "Income" })?.reportingClass, "revenue");
assert.equal(normalizeQuickBooksAccount({ Id: "3", Name: "Odd", AccountType: "Unknown", CurrentBalance: "bad" })?.currentBalance, null);

const revenue = normalizeQuickBooksAccount({
  Id: "4",
  Name: "Sales",
  AccountType: "Income",
  CurrentBalance: 200,
  CurrencyRef: { value: "USD" },
});
assert.ok(revenue, "valid income account should normalize");
const summary = summarizeQuickBooksAccounts([cash, revenue]);
assert.equal(summary.counts.cash, 1);
assert.equal(summary.counts.revenue, 1);
assert.equal(summary.balances["cash:USD"].total, 1250.5);
assert.equal(summary.balances["revenue:USD"].total, 200);
console.log("QuickBooks financial normalization tests passed.");
