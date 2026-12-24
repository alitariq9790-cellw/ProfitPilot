# ProfitPilot — Investor Pitch Deck
**Working fundraising target: $2,000,000 USD**  
**Status:** Draft for founder review · 24 December 2026

> This is a fundraising working document, not a claim that ProfitPilot has raised capital, achieved revenue, or completed production validation. Replace every bracketed item with verified founder/company information before sharing externally.

## 1. The opportunity
Shopify merchants operate across storefront, advertising, fulfilment, inventory, and accounting tools. ProfitPilot aims to bring operating performance and decision support into one workspace, with profit-aware reporting rather than revenue-only dashboards.

## 2. The problem
Merchants can struggle to reconcile:
- Store sales, discounts, refunds, and product costs.
- Advertising spend and marketing performance.
- Shipping, payment fees, and operating expenses.
- Customer economics, inventory decisions, and cash movement.
- Multiple stores and currencies.

The cost of fragmented data is slower decisions and an incomplete view of contribution.

## 3. The product
ProfitPilot is a Shopify-focused commerce performance platform. The current codebase includes work across:
- Profit dashboard, expense tracking, product/order contribution estimates, and data-quality warnings.
- Marketing analytics and attribution workflows, including first-touch, last-touch, linear, and weighted-position models.
- Customer profitability estimates and blended revenue LTV:CAC indicators.
- Inventory reorder intelligence.
- Shipping rate/label workflows, tracking, fulfilment, and refund/void handling.
- QuickBooks financial report normalization (read-only).
- Cash-flow/payout reconciliation workflows.
- Creative performance diagnostics.
- Merchant store linking and currency-separated consolidated reporting.
- MMM and geo-incrementality analysis with explicit readiness/limitations safeguards.

**Important:** These are codebase capabilities and test coverage, not proof that every provider flow works in production. Live Shopify, ad-platform, carrier, accounting, and multi-store validation remains a launch gate.

## 4. Why now
As commerce businesses add channels, products, markets, and stores, revenue dashboards alone are insufficient. A useful operating layer must connect sales to costs, acquisition, fulfilment, and cash while showing where the underlying data is incomplete.

## 5. Initial customer
Proposed beachhead (validate with interviews):
- Shopify brands with meaningful recurring order volume.
- Teams spending on paid acquisition and needing contribution-level decisions.
- Operators managing multiple stores, currencies, or fulfilment workflows.
- Founders and finance/growth leads who currently reconcile several tools.

Do not present this segment as proven demand until customer interviews and paid pilots confirm it.

## 6. Business model
Proposed subscription packaging (not yet validated):
- Starter: $99/month — core store profitability and reporting.
- Growth: $199/month — customer, marketing, and deeper operational analytics.
- Scale: $299/month — expanded integrations and workflows.
- Advanced: $500/month — multi-store, advanced measurement, and automation, subject to feature availability and support costs.

Pricing must be validated through willingness-to-pay interviews and paid pilots. Avoid selling features that are not production-ready.

## 7. Competitive positioning
Triple Whale and other commerce analytics products are established competitors. ProfitPilot should not claim full feature parity. Its potential differentiation is a unified, transparent operating view spanning profitability, fulfilment/shipping, inventory, finance, and measurement, with explicit data-quality and uncertainty disclosures.

Competitive claims, feature counts, pricing, and market comparisons must be refreshed from public competitor sources before investor circulation.

## 8. Evidence and traction
**Verified engineering evidence currently available:**
- Preview branch: `test-mode-no-payments`.
- Latest recorded full CI success in project notes: commit `abe33c293de0c153e2a465791ff26381220a404c`, run [51520963999](https://github.com/alitariq9790-cellw/ProfitPilot/actions/runs/51520963999).
- CI included TypeScript, Prisma validation/migrations, regression suites, and Vercel build.

**Not yet established by this document:**
- Paying customers, MRR/ARR, retention, churn, CAC, LTV, conversion, production uptime, or independently verified merchant outcomes.
- Successful end-to-end live validation across all integrations.
- A production-ready attribution demo; a reported blank-page/HTTP 200 rendering issue needs diagnosis.

Insert verified figures only:
- Active paying merchants: [ ]
- MRR / ARR: [ ]
- 90-day logo retention: [ ]
- Gross margin: [ ]
- Pilot merchants and outcomes: [ ]
- Live integrations validated end to end: [ ]

## 9. Go-to-market
1. Recruit 5–10 design partners from Shopify brands.
2. Run onboarding with a defined data-validation checklist.
3. Convert successful pilots into paid subscriptions.
4. Publish case studies only with merchant permission and measured baselines.
5. Build a repeatable acquisition channel through Shopify agencies, ecommerce operators, and founder-led outbound.
6. Expand pricing only after support load and customer ROI are understood.

## 10. Fundraising ask — working scenario
**Target raise: $2,000,000 USD.** The amount is a planning assumption, not an offer or commitment. Raise size and instrument (SAFE/equity/convertible note) require investor and legal review.

Proposed use of funds (planning allocation):
- 35% — product engineering, reliability, and data infrastructure ($700,000).
- 25% — integrations, security, privacy, and production validation ($500,000).
- 20% — design partners, customer success, and go-to-market ($400,000).
- 10% — analytics/measurement research and independent validation ($200,000).
- 10% — legal, finance, compliance, and operating reserve ($200,000).

This is an initial allocation hypothesis, not a costed operating budget. Build a role-by-role hiring plan, vendor budget, runway model, and milestone-based drawdown before investor circulation. Consider staging capital against validated milestones.

## 11. Milestones funded
First 6 months (proposed; budget and staffing plan required):
- Complete live validation with 5–10 design-partner stores.
- Close critical attribution identity/deduplication and spend-reconciliation gaps.
- Verify multi-store owner linking and cross-store data isolation.
- Complete provider sandbox and live test matrix for shipping, ads, and accounting integrations.
- Establish observability, incident response, security review, and reliable migrations.
- Convert initial pilots to paid accounts and publish measured outcomes.

Months 6–12 (proposed):
- Demonstrate repeatable onboarding and retention.
- Reach [target paying merchants] and [target MRR] based on validated conversion economics.
- Expand integrations based on customer demand.
- Establish independent measurement validation for MMM/incrementality.

## 12. The team
Founder: [Name, role, relevant experience]  
Engineering: [Team and responsibilities]  
Advisors: [Only confirmed advisors]

Do not invent team members, credentials, partnerships, or endorsements.

## 13. Closing
ProfitPilot's ambition is to help Shopify merchants understand not only what they sold, but what they kept, what drove it, and what operational decision to make next.

**Contact:** [Founder email] · [Company/legal entity] · [Website]
