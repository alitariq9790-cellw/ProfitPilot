# Shopify Profit Dashboard

A Shopify embedded app built on Shopify's React Router app template. This development build adds a profit dashboard, manual expense tracking, product profitability, transparent rule-based recommendations, and automatic data-quality alerts.

## Included in this build

- Shopify embedded-app authentication retained from the official starter.
- Last-30-days order revenue from Shopify Admin GraphQL (currently capped at 100 orders per request).
- Product cost (COGS) read from Shopify inventory item unit costs when populated.
- Store-specific manual expenses for advertising, shipping, payment fees, packaging, staff, warehouse, software and other costs.
- Estimated profit = Shopify order revenue - known product costs - recorded expenses.
- Product profitability table with gross profit and margin shown only when every loaded line for that product has a known unit cost.
- Advertising spend summary based on manually recorded Advertising expenses.
- Rule-based recommendations and alerts for missing costs, high recorded ad-spend share, negative gross-profit products and the 100-order sample limit.

## Not yet connected / not production-ready

- Meta Ads and Google Ads OAuth, campaign sync, campaign-level ROAS and attribution are not implemented. Advertising spend must be entered manually.
- A generative AI provider/chat is not connected. The Profit Manager page currently uses transparent rules and should be treated as an insights preview, not an AI model.
- Email, SMS or push delivery for alerts is not implemented; alerts appear inside the app.
- Order pagination, background sync, webhook-driven historical storage and full refund reconciliation are not implemented.
- Profit is an estimate, not a reconciled accounting statement. Taxes, shipping revenue, discounts, payment processor charges, duties and other costs may be missing unless reflected in the available order totals or entered as expenses.
- Expenses are currently treated as USD. Currency-aware expense storage and conversion are required for multi-currency stores.
- Product matching currently groups line items by product title; production reporting should use stable Shopify product/variant IDs.
- The starter uses SQLite for local development. Production requires a durable database and persistent session storage.

## Setup

Requirements: Node.js 22.12+, npm, Shopify CLI, and a Shopify Partner/development store.

1. Install dependencies: `npm install`
2. Link the app: `shopify app config link`
3. Configure environment and app credentials using Shopify CLI.
4. Set up database: `npm run setup`
5. Start development: `npm run dev`

The app requests `read_orders`, `read_products`, and `read_inventory`. After changing scopes, update the app configuration and reinstall/update the app on the development store so the new permissions are granted.

## Next milestones

1. Add cursor pagination and durable order/line-item/refund sync.
2. Use Shopify product and variant IDs for stable product-level reporting.
3. Add currency-aware expenses and configurable fee/shipping assumptions.
4. Implement Meta Ads and Google Ads OAuth and scheduled campaign sync.
5. Add a secured optional AI provider integration with evidence-grounded recommendations and cost controls.
6. Add alert preferences and email/in-app notification delivery.
7. Reconcile profit calculations against real merchant statements before public launch.

## License

The upstream Shopify starter is MIT licensed. Keep the original `LICENSE.md` and copyright notice when distributing derivative copies.

## Revenue and product-cost calculation notes

- The dashboard now paginates Shopify orders (100 per page) and line items (250 per page), with a 10,000-order request safety ceiling.
- Cancelled orders are excluded. Revenue uses Shopify's current order subtotal in shop currency when available, rather than the total including shipping and tax. Shopify's current line-item quantities and discounted unit prices are used for product-level sales where available.
- Product cost now prefers an immutable per-order-line snapshot. New orders are captured by the orders/create webhook; older orders are backfilled at first observation and clearly labeled as first-seen rather than verified order-time costs.
- Missing unit costs are not guessed. Product margins are marked incomplete when any sold units for that variant lack a cost.
- Expenses are still stored as numeric amounts without a currency code and the expense-entry screen currently labels them USD. Do not mix currencies; multi-currency expense storage/conversion remains to be implemented.
- This code has not been verified against a live Shopify development store or passed a local production build in this environment. Run `npm install`, `npm run setup`, `npm run typecheck`, and `npm run build`, then validate totals against a Shopify test store before launch.

## Profit & Revenue Intelligence (Stage A)

The dashboard supports 7-, 30-, 90-, and 365-day reporting windows. It reads sales from Shopify order current subtotals in the store currency, excludes cancelled orders, paginates Shopify orders and line items up to a 10,000-order request safety ceiling, and compares known product costs with recorded expenses. Product profitability uses the inventory unit cost currently stored in Shopify; it is not a historical cost snapshot. Expenses are entered manually and are interpreted in the shop's currency. The resulting profit is an estimate, not an accounting reconciliation.

Before production launch, add durable background synchronization, reconcile refunds/returns and order edits against a test store, and validate every metric against Shopify reports. The dashboard currently fetches order history on page load rather than using a warehouse or scheduled sync.


## Historical product-cost snapshots (Stage A)

- New Shopify orders are subscribed through the `orders/create` webhook. The handler fetches every order line and records the variant's Shopify inventory unit cost in `OrderLineCostSnapshot`.
- Cost records are unique per shop and Shopify order-line ID. A later edit to a variant's current inventory cost does not overwrite an existing order-line snapshot.
- The dashboard also backfills snapshots for older orders the first time it sees them. Those rows use `dashboard_first_seen`; they are **not proof of the historical cost on the original order date**. Review or correct them before relying on historical profit.
- Lines without a Shopify unit cost are not frozen as zero-cost records. They remain missing until a cost is available.
- Run the Prisma setup/migration workflow after deploying this schema change (`npm run setup`). Redeploy the Shopify app so the new `orders/create` webhook subscription is registered.

This is a development implementation and still requires a real development-store test, including webhook delivery, duplicate retries, variant cost changes, and large orders.


## Stage A accuracy and background sync setup

### Database migration

Run `npm run setup` after updating the project. This generates Prisma Client and applies the new `OrderSyncJob` migration. Keep the database on persistent storage in production; the template's SQLite database is not suitable for ephemeral server filesystems or multiple app instances. Use a persistent volume or migrate Prisma to a managed PostgreSQL database before scaling.

### Webhook sync worker

The app requests `read_all_orders` for reports beyond Shopify's default recent-order access window. Shopify approval may be required before this scope is granted; without it, older portions of the 365-day range may be unavailable. The app subscribes to `orders/create`, `orders/updated`, and `refunds/create`. Updated/refunded orders are queued in `OrderSyncJob`; the worker endpoint is `POST /internal/sync-worker` and requires `Authorization: Bearer <SYNC_WORKER_SECRET>`. Set a long random `SYNC_WORKER_SECRET` in the hosting environment, then call this endpoint from a scheduler every minute. Each run processes up to 20 jobs. Failed jobs retry up to eight attempts; inspect failed jobs and server logs. Do not expose the secret in browser code.

The worker refreshes immutable order-line cost snapshots. The dashboard still fetches Shopify order data when opened; this worker is not yet a complete precomputed analytics warehouse. For very large stores, move order ingestion and reporting aggregates to a durable queue plus PostgreSQL and scheduled aggregation jobs.

### Refunds, shipping, and payment fees

The dashboard subtracts refunded product-line subtotals from discounted product sales, reports customer-paid shipping separately, and uses remaining line quantities for product costs. Shipping collected from customers is not the same as carrier expense. Add actual courier charges under Expenses → Shipping, and Shopify Payments/gateway/card fees under Expenses → Payment fees. These costs are not guessed from order totals. Refund shipping/tax and gateway fee reversals may differ from product-line refunds; reconcile with Shopify Payments and accounting statements.

### Reconciliation

The dashboard shows a comparison against Shopify's current order subtotal for the selected order-created date range. It is a diagnostic, not an accounting certification: Shopify Analytics can use different timezone, attribution, refund, and order-edit definitions. Compare identical date ranges and store timezone.

### Validation status

This source package has not yet been connected to a live Shopify development store. After deployment, test a paid order, a discounted order, a partial line refund, a full return, a cancelled order, a shipping charge, and manual payment/shipping expenses. Confirm webhook deliveries in Shopify and inspect the dashboard reconciliation difference before using it for financial decisions.


## Stage B — Customer and marketing intelligence

Stage B adds a Customer Intelligence page with unique buyers, first-time versus repeat buyers (using Shopify's lifetime order count), repeat-customer rate, average order value, and average lifetime spend (using Shopify customer amountSpent). Guest checkouts are counted separately. The report has a 10,000-order safety ceiling.

It also adds a Marketing Analytics page and a `MarketingSpend` table for manually recorded spend by Meta, Google, Pinterest, influencer, affiliate, and other channels. This supports channel spend reporting only. It does not claim campaign-level ROAS, conversion attribution, or ad-platform synchronization.

After updating, run `npm run setup` to apply the new Prisma migration, then deploy the Shopify app. Customer analytics requests the `read_customers` scope in addition to order access. Reauthorize/reinstall the app after deploying the scope change. Shopify may require additional protected customer data approval depending on the customer fields and app distribution; this implementation avoids reading customer names, emails, phone numbers, and addresses.

## Stage C — attribution groundwork

Stage C adds `/app/attribution`, a Shopify-order UTM/referrer report. It reads `landingPageUrl` and `referringSite` from Shopify orders, groups orders by `utm_source` / `utm_campaign`, and reports order count, identified customers, revenue, and an indicative ROAS only when a matching manual marketing-spend entry exists.

### Tracking setup

Add consistent parameters to paid campaign destination URLs, for example:

`?utm_source=meta&utm_medium=paid_social&utm_campaign=spring_sale`

Use the same campaign name in **Marketing Analytics** when recording spend. Supported source classifications include Meta/Facebook/Instagram, Google, Pinterest, email, affiliate, and other identified referrers. Orders without UTM or referrer data are kept in an Unattributed group rather than guessed.

### Important limitations

- This is landing-page / UTM attribution, not a multi-touch attribution model.
- Spend still needs to be entered manually. Meta and Google OAuth/API connections are not enabled by this release; they require each provider's app registration, review where applicable, and merchant authorization.
- Campaign ROAS is indicative and depends on consistent campaign naming. It is not the same as platform-reported ROAS or incremental lift.
- Revenue uses Shopify's current order total and can reflect later refunds/adjustments; use the profit dashboard's refund reconciliation for net-profit analysis.
- Large stores are capped at 10,000 orders per report request to protect app response time.

### Deploy

No new database migration is required for this Stage C update. Deploy the app with the existing Stage B migrations applied, then open **Marketing attribution** in the app navigation. Ensure the app's granted order scope allows access to the requested reporting period; Shopify's historical-order access approval is separate from this code change.


## Stage D — advertising platform connections and spend imports

This release adds OAuth connection entry points for Meta Ads and Google Ads; encrypted-at-rest OAuth tokens (AES-256-GCM); account ID selection; a manual sync action; daily campaign spend upserts; and imported spend in the attribution report.

### Required environment variables

- `ADS_TOKEN_ENCRYPTION_KEY`: exactly 64 hexadecimal characters (32 random bytes). Generate with `openssl rand -hex 32`.
- `META_CLIENT_ID`, `META_CLIENT_SECRET`; optional `META_GRAPH_VERSION` (defaults to v27.0).
- `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_ADS_DEVELOPER_TOKEN`; optional `GOOGLE_ADS_API_VERSION` (defaults to v23).
- (No TikTok credentials are required.)
- `SHOPIFY_APP_URL`: public HTTPS app base URL, used to construct provider callback URLs.

Register these exact callback URLs in each provider's developer console: `/auth/ads/meta/callback` and `/auth/ads/google/callback`. The provider authorization/start URLs are `/auth/ads/meta/start` and `/auth/ads/google/start`.

### Provider approvals and limitations

Meta requires a Meta developer app and suitable Marketing API permissions (including `ads_read`), with app review/advanced access as applicable. See https://developers.facebook.com/docs/marketing-api/insights/. Google Ads requires OAuth consent configuration, Google Ads API enabled, and a Google Ads developer token; Google documents both OAuth and developer-token requirements at https://developers.google.com/google-ads/api/rest/auth and https://developers.google.com/google-ads/api/docs/oauth/overview. Provider approval is not supplied by this source code.

The OAuth callback currently saves a default connection record; after connecting, the merchant must enter the provider ad-account/advertiser ID in the Ads Connections page. Account discovery and multi-account selection are not yet implemented. Provider API versions, account permissions and Google Ads developer-token access level must be validated using approved developer accounts. Meta long-lived token exchange/refresh is not automated in this iteration; reconnect if a provider token expires. Google refresh is implemented. Sync imports a rolling 30-day window on demand; configure a scheduler to call an authenticated sync endpoint only after adding a secure scheduled-worker route. Do not expose tokens to the browser.

### Multi-touch attribution status

The current attribution report imports platform campaign spend and matches campaign names, but Shopify's `landingPageUrl` and `referringSite` alone are not a sequence of customer touchpoints. Therefore true first-touch, last-touch and linear multi-touch revenue allocation is NOT implemented. To implement defensible multi-touch attribution, add a storefront app pixel/customer-events extension with consent-aware touchpoint collection, persistent first-party visitor IDs, order/customer identity stitching, privacy retention/deletion workflows, and deduplication. Do not call platform-reported conversion value or UTM landing-page revenue multi-touch attribution.

After applying the migration, run `npm run setup`, `npm run typecheck`, and `npm run build`. This code has not been tested against live provider accounts.


### Scheduled automatic spend imports

Set `ADS_SYNC_WORKER_SECRET` to a long random secret. Configure your hosting scheduler to send `POST https://YOUR_APP_HOST/internal/ads-sync-worker` every 6 hours with header `Authorization: Bearer YOUR_ADS_SYNC_WORKER_SECRET`. The worker syncs all connected provider accounts and upserts the rolling last 30 days. This scheduler must be configured by the operator; it is not automatically created by Shopify. Use persistent PostgreSQL for production multi-instance deployments rather than the starter's SQLite file.


## Stage E — consent-aware storefront tracking and multi-touch attribution

Stage E adds a Shopify Web Pixel app extension and first-party event collection endpoint. The pixel subscribes to page, product, collection, search, cart, checkout-started, and checkout-completed events. It sends Shopify's pseudonymous pixel `clientId`, event ID, timestamp, page URL/referrer, UTM parameters, and the completed order ID when available. It does not collect checkout email, phone, or address.

The app adds `/app/pixel` to create the pixel for the current shop and `/api/attribution-events` to receive events. Required Shopify privacy compliance webhook routes are also registered: customer data request, customer redact, and shop redact. Shop redact and app uninstall remove shop-scoped data and provider credentials; customer-redact requests are acknowledged because the app does not persist customer profile fields or map pixel visitor IDs to customer IDs. The ingestion endpoint validates a store-specific random token, limits payload size, rejects stale/future timestamps and unsupported event types, and deduplicates event IDs. When checkout completion includes an order ID, earlier events for that visitor are associated with the order. New database tables are `AttributionPixelConfig` and `AttributionTouchpoint`; apply the migration before running the app.

The attribution report now includes three observed-journey models:
- **First touch:** all order revenue is credited to the first distinct campaign/channel in the captured journey.
- **Last touch:** all order revenue is credited to the last distinct campaign/channel.
- **Linear:** revenue is divided equally across distinct campaigns/channels in the observed journey.

Repeated events for the same campaign within one order journey are collapsed to one distinct campaign for model allocation. The models include only orders whose pixel touchpoints were successfully linked to an order. Orders with no linked pixel journey are excluded from these model totals; the existing Shopify landing-page/referrer report remains available as a separate single-touch diagnostic.

### Stage E setup

1. Update the app scopes to include `write_pixels` and `read_customer_events`; merchants must reauthorize the app after the scope change.
2. Install workspace dependencies so the `@shopify/web-pixels-extension` package is available to the extension.
3. Apply Prisma migrations (`npx prisma migrate deploy`) and generate the client (`npx prisma generate`).
4. Set `SHOPIFY_APP_URL` to the public HTTPS app origin. The pixel sends events to `${SHOPIFY_APP_URL}/api/attribution-events`.
5. Deploy the app and extension with Shopify CLI (`shopify app deploy`).
6. Open **Storefront tracking** in the embedded app and choose **Install attribution pixel**. If Shopify requires confirmation, activate it under Shopify Admin → Settings → Customer events.
7. Test with a consented storefront session and a test order. Verify events in the database and check that the order appears in a multi-touch model.

### Important limitations

- Tracking begins only after pixel installation and only when Shopify's configured consent purposes permit it. The extension declares analytics and marketing consent as required and declares sale-of-data disabled.
- A visitor journey is linked using Shopify's pseudonymous pixel `clientId` and the `checkout_completed` order ID. This joins events within the same browser/client identity; it does not resolve the same person across separate devices or browsers. Cross-device matching requires a reliable authenticated identity signal and an appropriate Shopify customer-data permission/compliance design. This release deliberately does not use email or phone to guess identity. If the completion event is blocked, not delivered, or lacks an order ID, the journey will not be linked.
- The model is campaign-touchpoint attribution, not platform-reported attribution and not a claim of causal incrementality. Stage E.1 adds configurable position-based weighting: first, middle and last position percentages must total 100. One-touch journeys receive 100%; two-touch journeys normalize the first/last weights because no middle position exists. This is not time-decay weighting.
- The model uses a 90-day touchpoint lookback before the selected order-report start date. First/last/linear/weighted allocations use Shopify order current total revenue in the selected report period; refunds, cancellations, and later order edits can make this differ from final net revenue.
- The app's current SQLite database is suitable for local development only unless the host provides durable single-instance storage. Use PostgreSQL and add retention/deletion automation before production scale.
- No production Shopify store, consent banner, browser, or provider account was available in this build session. Deploy and test the pixel on a development store before treating it as production-verified.


### Stage E.1 — weighted attribution and validation runbook

This update adds editable first/middle/last position weights in **Marketing attribution**. The three whole-number values must total 100. The weighted model allocates each order across distinct campaign positions and normalizes weights for journeys with only two positions. Existing first-touch, last-touch and linear columns remain unchanged. The database migration `20261206020000_attribution_weights` adds the three settings to `AttributionPixelConfig`; run `npx prisma migrate deploy` and `npx prisma generate` before starting the app.

#### Dependency installation and build

Use Node.js 22.12 or newer. From the project root, run `npm install`, then `npm run setup`, `npm run typecheck`, and `npm run build`. The project uses an npm workspace for `extensions/attribution-pixel`, so the Shopify Web Pixels Extension package is installed with the root workspace install. If npm reports registry DNS/network errors, resolve outbound access to `registry.npmjs.org` and retry; do not treat an interrupted install as a successful build. Commit the generated lockfile from a successful install so deployments use reproducible dependency versions.

#### Development-store consent test

1. Create/use a Shopify development store and connect it with `shopify app dev`.
2. Confirm the app has the `write_pixels` and `read_customer_events` scopes and reauthorize the test store after scope changes.
3. Deploy the app and pixel extension using `shopify app deploy`; install the app on the development store.
4. In the app, open **Storefront tracking** and install the pixel. Confirm its status in Shopify Admin → Settings → Customer events.
5. Open the storefront in a clean browser session. Accept analytics and marketing consent in the store's consent banner. Visit a tagged landing URL, for example `?utm_source=meta&utm_medium=paid_social&utm_campaign=qa_stage_e`, then visit a product and begin checkout.
6. Complete a test order. Verify the pixel's events are arriving at `/api/attribution-events`, that the checkout completion contains an order ID, and that earlier events from the same pixel client are linked to that order.
7. Repeat while rejecting analytics/marketing consent. Verify that the pixel does not send events that require the denied purpose. Also test duplicate event delivery and confirm the unique `(shop, eventId)` constraint prevents duplicate rows.
8. In **Marketing attribution**, compare first, last, linear and weighted totals. Test weights such as 50/0/50 and 20/30/50; verify the three settings must sum to 100 and that a one-campaign journey receives 100% credit.

A live development-store test cannot be completed from source code alone: it requires the merchant's Shopify test store, app installation, consent banner, and a completed test order. No cross-device identity resolution is claimed until a separately consented, authenticated customer identity flow is designed and tested.

## Profit data coverage and confidence guard

The dashboard now displays a source-data coverage panel alongside estimated profit. It reports the share of sold/non-restocked units with known Shopify unit costs, incomplete refund status, expense-entry coverage, and reporting-limit warnings. It deliberately does not present this as an accounting accuracy score: manually unentered costs, taxes, duties, inventory adjustments and timing differences can still affect actual profit. The helper is covered by `npm run test:profit-quality`.

## 500-concurrent-user performance work (Cloudflare readiness)

This revision adds a per-shop/per-range PostgreSQL profit snapshot cache with a 60-second freshness window and a database refresh lease. It prevents repeat page views for the same shop from independently paginating Shopify's full order history. While a refresh is running, users receive the last complete snapshot; a first-ever cold cache is single-flight and briefly waits for its first calculation. Apply the new `DashboardSnapshotCache` migration with `npm run setup`.

This is a performance improvement, **not proof of 500 concurrent-user capacity**. It does not yet replace live Shopify reads with a complete locally synchronized order/refund warehouse, and separate shops each need their own initial snapshot. See `CLOUDFLARE_500_USER_READINESS.md` for the remaining Cloudflare Workers runtime port, Free-plan quotas, and the 500-VU k6 test procedure.

## High-concurrency dashboard and Cloudflare deployment status

The profit dashboard uses a per-shop/per-range 60-second snapshot cache with stale-while-revalidate behavior and a database lease protected by a unique fencing token. Apply all Prisma migrations before deploying this revision. The repository also includes an authenticated k6 script at `scripts/load-test-dashboard.js`; it requires a dedicated test-store session cookie and an external k6 runner.

**Important:** this revision is not a Cloudflare Workers deployment. The current server entry, Shopify adapter/session storage, Prisma client, and multiple crypto modules still rely on Node runtime APIs. See `CLOUDFLARE_500_USER_READINESS.md` for the blockers and acceptance test. Do not claim 500 concurrent users are supported until the Worker migration (if selected) and real multi-shop load tests pass.


## Meta Ads — ad-level performance
The Advertising connections page now imports Meta Insights at both campaign and ad level for a rolling 30-day window. The ad-level report stores daily spend, impressions, clicks, link clicks, CTR, CPC, CPM, Meta-attributed purchases, purchase value and purchase ROAS, and ranks ads by reported purchase value / spend. Run the included Prisma migration before deploying this version. Configure `META_CLIENT_ID`, `META_CLIENT_SECRET`, `ADS_TOKEN_ENCRYPTION_KEY`, and a valid Meta Marketing API app with `ads_read`; merchants must authorize the app and enter their Meta ad-account ID (typically `act_...`). Meta-reported purchase attribution is not the same as reconciled store revenue or net profit. Do not describe it as profit until joined to store orders, refunds and product/fulfilment costs. API availability and fields depend on Meta app access, account permissions and API version.
