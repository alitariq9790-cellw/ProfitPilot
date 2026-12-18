# Shopify Profit Intelligence — implementation notes

## Added in this update

- Product-level gross profit remains available from discounted Shopify order lines, successfully processed refund line items and first-seen per-order-line unit-cost snapshots.
- Product-level **net contribution** now allocates customer-paid shipping revenue and recorded store expenses across products in proportion to each product's net sales share. The allocation includes recorded shipping, payment-processing and other expense categories. When Meta ad-level data is synced in the Shopify store currency, synced Meta spend replaces the manual `Advertising` expense category to avoid double counting; otherwise manual `Advertising` expenses are used.
- Product rows show gross profit, allocated costs, net contribution and net margin. A product with missing unit cost is not assigned a net contribution or net margin.
- Rule-based alerts detect negative allocated product contribution, product net margin below 10%, product refund rate at or above 15%, a material difference from Shopify's current subtotal benchmark, and Meta ads whose Meta-reported purchase ROAS is below 1.0x.
- Daily `ProfitTrendSnapshot` records allow a store-level margin comparison against the latest saved snapshot from the previous seven days. A fall of at least 2.5 percentage points triggers an alert.
- Shipping and payment-fee expense categories are compared with the previous reporting window; an increase greater than 20% and at least 5 store-currency units triggers an alert.

## Calculation and interpretation limits

- Product allocation is **blended revenue-share allocation**, not actual SKU-level shipping-label costs, payment gateway fees or ad attribution. It is intended as a management estimate.
- Actual carrier charges and payment-processing charges must be entered as expenses; Shopify customer-paid shipping is revenue, not carrier cost.
- Meta's reported purchase value and ROAS are attributed metrics. A ROAS below 1.0x is a warning signal, not a definitive calculation of ad profitability. Product-level Meta spend is allocated by revenue share because the current data model does not reliably match every ad to Shopify product SKUs.
- If Meta ad data uses a currency different from the Shopify shop currency, those rows are excluded from the store-currency calculation and a warning is shown.
- If Meta data is synced, the manual `Advertising` category is replaced by synced Meta spend in the calculation. Do not put non-Meta spend in that same category while Meta sync is active; use a distinct expense category for other channels.
- The store margin trend alert requires at least two daily dashboard snapshots. On the first day there is no prior baseline.
- A Shopify subtotal difference can reflect order edits, refund timing, taxes, date boundaries or differing report semantics; the alert asks the merchant to investigate rather than declaring an accounting error.
- Missing product costs, incomplete refund transactions, absent expense entries, taxes, duties, inventory adjustments and cash timing can still change actual profit. The result is not an audited accounting statement.

## Database and validation

- New migration: `20261215010000_profit_intelligence` creates `ProfitTrendSnapshot`.
- Apply with `npx prisma migrate deploy`, then regenerate Prisma Client with `npx prisma generate` (or the project's setup workflow).
- Focused tests: `npm run test:profit-intelligence`, `npm run test:profit-quality`, and `npm run test:refunds`.
- A full typecheck, build, database migration run and live Shopify/Meta account test still require dependencies, database credentials and connected development accounts. Do not call this production-verified until those checks pass.
