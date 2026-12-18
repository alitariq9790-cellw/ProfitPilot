# ProfitPilot Autopilot implementation status

## Added in this revision
- Shopify-embedded `/app/autopilot` page and navigation entry.
- 30-day profit, margin, expense, refund, missing-cost and rule-alert data from the existing Shopify profit engine.
- Rule-based risk/opportunity queue with one-click creation of approval records.
- Meta ad-level spend, purchase value and ROAS monitoring from synced ad insight rows.
- Shopify inventory check for up to 100 variants, low-stock flag (5 or fewer units) and approximate days-of-cover flag (under 14 days) using last-30-day product sales matched by product title.
- Indicative business-health score based on profit margin, missing costs and detected recommendations.
- Price/ad-spend scenario calculator with bounded inputs and explicit constant-volume assumptions.
- Merchant-defined monthly profit goal stored in the existing AI operator action table.
- Approval queue and manually recorded outcome/profit-impact feedback loop.
- Links to existing customer cohort and supplier/competitor-price workflows.

## Limitations
- Rule-based decision support only; no generative AI provider or hourly AI scheduler is connected by this change.
- No autonomous Shopify price, inventory, Meta budget, campaign, or customer-message changes. Approval is recorded but does not execute an external action.
- Inventory reads are capped at the first 100 variants; days cover is approximate because sales are matched by product title, not variant/SKU. Supplier lead-time forecasting and automatic purchase orders are not implemented.
- Competitor prices are merchant-entered observations; no automated competitor crawling.
- Monthly goals are stored as operator action records; there is no dedicated goal history or scheduled progress evaluator yet.
- Business health score is a heuristic, not a validated benchmark.
- Scenario calculator assumes unit volume stays unchanged and is not a demand-elasticity forecast.
- Outcome impact is manually reported by the merchant, not independently attributed or verified.

## Verification
- Source package updated and archive integrity checked.
- Full TypeScript check, build, Prisma validation, Shopify installation and live Shopify/Meta account tests have not been run in this environment because dependencies and credentials are unavailable.
