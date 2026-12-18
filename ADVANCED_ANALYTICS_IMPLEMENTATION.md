# Advanced analytics implementation notes

This update adds a first implementation layer for the requested Shopify + TikTok Shop analytics roadmap. It does not represent a completed, production-certified Triple Whale replacement. Provider permissions and live seller/advertiser testing remain required.

## Included in this source update

- TikTok Shop Seller Center OAuth start/callback with one-time state validation.
- Server-side AES-GCM token storage using `ADS_TOKEN_ENCRYPTION_KEY` (same existing encryption helper as the ad-platform integration).
- Signed TikTok Shop Open API requests and authorized-shop lookup.
- Manual sync for the last 30 days of TikTok Shop orders and product catalogue.
- Normalized TikTok Shop order-line records and merchant-editable unit costs.
- Product contribution calculation that flags missing costs rather than treating them as zero.
- Data models and UI for product performance, video performance and creator/affiliate metrics.
- Optional Seller Affiliate order sync for creator-attributed orders and commission fields when the approved response includes creator commission values.
- TikTok Ads ad-level creative reporting attempt, in addition to the existing campaign report. If the advertiser does not have the relevant reporting access/metrics, campaign sync remains available and creative data stays empty.
- Customer cohort retention view based on pseudonymous Shopify customer IDs; existing customer page continues to provide Shopify lifetime spend.
- Saved custom dashboard workspaces and governed read-only SQL report templates. The SQL runner accepts only the included parameterized report keys; it does not accept arbitrary SQL.
- AI recommendation approval queue. This release does not connect a generative model or execute external actions; approval records are not equivalent to completed actions.

## Required setup

1. Create/enable an application in TikTok Shop Partner Center.
2. Configure the seller redirect URL exactly as:
   `https://YOUR_PUBLIC_APP_HOST/auth/tiktok-shop/callback`
3. Configure the server environment:
   - `TIKTOK_SHOP_APP_KEY`
   - `TIKTOK_SHOP_APP_SECRET`
   - `TIKTOK_SHOP_SERVICE_ID`
   - `TIKTOK_SHOP_REGION=US` for US shops, otherwise `ROW` for supported non-US regions
   - `ADS_TOKEN_ENCRYPTION_KEY` (64 hex characters / 32 bytes)
4. Apply the new database migration with `npm run setup` (or `npm run db:deploy` in production after Prisma Client has been generated).
5. Reinstall/re-authorize the Shopify app if Shopify scopes have changed.
6. Connect a TikTok Shop seller from **TikTok Shop intelligence** and grant the requested scopes in Partner Center.
7. Test with a TikTok Shop development seller first. Verify the authorized shop, currency, order totals, order-line values and product costs against Seller Center before relying on financial calculations.

## TikTok Shop API scopes to request

Request only the scopes your Partner Center app is eligible for and needs. The implementation's seller connection and initial sync require the equivalent of:

- Shop Authorized Information (`seller.authorization.info`) to retrieve authorized shops / shop cipher.
- Order Information (`seller.order.info`) for order search.
- Product Basic (`seller.product.basic`) for product catalogue search.
- TikTok Shop Analytics (`data.shop_analytics.public.read`) for product/video analytics endpoints.
- Applicable Seller Affiliate API permissions for creator/affiliate metrics. The affiliate order search endpoint is wired as an optional best-effort sync; exact commission mapping depends on the response fields available to your app and the approved scope. Validate commission totals against Affiliate Center before exposing them as settled amounts.

TikTok Shop analytics availability, fields, data latency and market support vary by API version and seller region. Product/video analytics may be T-1. Confirm the latest API reference and granted scopes in Partner Center before enabling a metric in a paid plan.

## Important implementation limits

- The seller connection stores the first shop returned by Get Authorized Shops. Multi-shop-per-seller selection and separate per-shop token/cipher records are not yet implemented.
- Order sync is a bounded manual 30-day pull with up to 20 pages. It is not yet a durable scheduled queue or webhook-driven incremental sync.
- The first product/video analytics response mapping is defensive and needs validation against real API payloads. Unsupported or unauthorized analytics calls are intentionally treated as optional; order/catalog sync can still complete.
- Product performance metrics are separate from the product catalogue and need Analytics scope.
- Creator commissions require the seller Affiliate API permission and endpoint-specific mapping. The UI and persistence model are prepared, but do not imply that commission amounts have been imported until populated from an approved API.
- TikTok Ads creative reporting uses the separate TikTok for Business Ads connection. Seller Center OAuth tokens are never reused as Ads tokens.
- Ad creative metric names vary by account/report access. Validate the requested metrics with an approved advertiser; the creative sync is best-effort and does not fabricate GMV.
- Product unit costs are manually entered. Applying a current cost to older order lines is only an estimate if historical costs changed; reconcile historical COGS separately.
- Attribution uses the existing consent-aware pixel touchpoints and configured first/middle/last weights. It is only as complete as observed consented browser journeys; it is not a causal incrementality model and does not guarantee cross-device identity resolution.
- Cohort retention uses up to 10,000 Shopify orders from the last 12 months and identified customers only. Guest orders are excluded from customer cohorts.
- SQL reporting is deliberately restricted to prebuilt, parameterized read-only templates scoped to the authenticated Shopify shop.
- AI actions remain approval-only. Do not enable autonomous ad spend changes, customer messaging, discounts, refunds or store edits until specific action adapters, permission boundaries, audit logs and rollback controls have been implemented and reviewed.

## Validation still required before production

- Run `npm run setup`, `npm run typecheck`, `npm run lint`, and `npm run build` in an environment with dependencies installed.
- Complete TikTok Partner Center review and seller authorization using a development shop.
- Verify signed request behavior, refresh-token rotation, deauthorization, missing-scope errors and webhook authenticity against TikTok's current documentation.
- Reconcile at least one paid order, cancelled order, partial refund, full refund, multi-line order, creator-attributed order and product cost against Seller Center.
- Validate the exact product/video analytics response shapes and supported markets.
- Validate TikTok Ads ad-level creative reporting using a real approved advertiser account.
- Add durable scheduled sync, idempotent webhook ingestion, retries, dead-letter handling and rate-limit backoff before scaling to hundreds of active stores.
- Load test the actual deployed app and database; the existing 500 virtual-user test harness is not proof of 500 simultaneous analytics workloads.
