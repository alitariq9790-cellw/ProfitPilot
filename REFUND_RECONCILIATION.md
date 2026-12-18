# Refund and return reconciliation

## What this change does

- Reads Shopify refund transactions, refund line items, and refunded shipping lines for each order in the selected order cohort.
- Deducts refunded product revenue and shipping only when successful `REFUND` transactions cover the refund's recorded total.
- Includes refunded shipping tax when the order's prices are tax-inclusive.
- Keeps COGS for `NO_RESTOCK` refund quantities because those units were not returned to inventory.
- Keeps COGS for unconfirmed refunds and flags the report for review.
- Excludes successfully restocked/cancelled quantities from retained-unit COGS.
- Flags any refund, refund-line-item, or refund-transaction connection that exceeds the 250-item page requested by the app.

## Reporting-period semantics

The dashboard remains order-cohort based: it starts with orders created in the selected date range, then reconciles the refunds attached to those orders. A refund issued this month against an order created before the selected range is not yet included in a separate refund-date cash-flow report. That should be implemented as a distinct ledger/reporting view rather than mixing order dates and refund dates in one metric.

## Validation

Run:

```bash
npm run test:refunds
```

The focused tests cover successful refunds, `NO_RESTOCK`, pending transactions, and pagination warnings.

A full application build and live Shopify reconciliation test still require installing the project's dependencies and testing against a development store with representative refund/return scenarios. Do not treat this ZIP as production-certified until those checks pass.
