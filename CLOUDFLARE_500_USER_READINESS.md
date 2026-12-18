# Cloudflare Free: 500-concurrent-user readiness

## What was optimized in this source revision

- Added a PostgreSQL-backed, per-shop/per-range profit dashboard snapshot cache (60-second freshness window).
- Added a database refresh lease so concurrent cache misses do not all paginate the same Shopify order history.
- Added a unique refresh fencing token. A slow refresh whose lease expires cannot overwrite the result written by a newer refresh owner.
- Added stale-while-revalidate behavior: while one request refreshes an expired snapshot, other requests receive the last complete snapshot.
- Added a bounded cold-cache wait; requests return HTTP 503 with `Retry-After: 3` if the first snapshot is still being built. This avoids 500 requests independently launching the same expensive Shopify scan.
- Added indexes for the cache lookup and expiry cleanup paths.
- Added a k6 load-test script for a 500-VU authenticated dashboard test.

Apply all migrations, including the cache fencing-token migration, with `npm run setup` (or `npx prisma migrate deploy` followed by `npx prisma generate`). The snapshot is intentionally short-lived; Shopify order/refund changes can take up to 60 seconds to appear in this dashboard cache.

## Important deployment blocker: this repository is not Cloudflare-Worker-ready yet

The current app imports the Shopify Node adapter (`@shopify/shopify-app-react-router/adapters/node`), uses Node crypto and Buffer, creates a standard Prisma Client, and starts with `react-router-serve`. Those are Node-server assumptions. Deploying this exact build to Workers without a runtime migration is not a supported/verified deployment.

A proper Workers port still needs:

1. React Router's Cloudflare Vite plugin and a Workers entry point/configuration.
2. A Shopify authentication/session-storage path compatible with the Workers runtime.
3. Prisma configured for the Workers runtime with a supported PostgreSQL driver adapter and Cloudflare Hyperdrive binding; the current generated Node Prisma engine is not a drop-in Worker client.
4. Replacement or adaptation of Node-only crypto/Buffer usage to Web Crypto and Worker-compatible APIs.
5. Worker-compatible scheduled background jobs for Shopify order ingestion and advertising/TikTok synchronization.
6. A staging deployment and real concurrency tests. Do not deploy the current Node entry point as if it were already a Worker.

## Cloudflare Free constraints to design around

Cloudflare currently documents Workers Free at 100,000 requests/day and 10 ms CPU per request. Hyperdrive Free is documented at 100,000 database statements/day and approximately 20 origin database connections per configuration. These are hard planning constraints, not a promise of 500 concurrent application users. See:

- https://developers.cloudflare.com/workers/platform/limits/
- https://developers.cloudflare.com/hyperdrive/platform/pricing/
- https://developers.cloudflare.com/hyperdrive/platform/limits/
- https://developers.cloudflare.com/workers/framework-guides/web-apps/react-router/

A burst of 500 users can be compatible with a daily request quota if request volume is low, but each embedded-app navigation, loader/action request, webhook, asset/API request can add traffic. If each of 500 users generates 10 Worker requests in a day, that is 5,000 requests; if each generates 250, that is 125,000 and exceeds the Free daily allowance. The dashboard snapshot cache reduces Shopify API calls and database work but does not remove inbound Worker request charges.

Hyperdrive's roughly 20 origin connections on Free also means expensive/long-running database operations must be avoided. Keep transactions short, use pooled connections, index tenant/date filters, and move ingestion/aggregation to scheduled workers.

## How to test the 500-user target

Install k6 on a machine outside the production Worker. Then set:

- `DASHBOARD_URL`: full authenticated dashboard URL, including required Shopify query parameters.
- `SESSION_COOKIE`: valid session cookie from a dedicated Shopify development store.
- `VUS=500`

Run:

```bash
k6 run scripts/load-test-dashboard.js
```

The script ramps to 500 virtual users, sustains the load, checks HTTP 200 responses and measures p95 latency. It uses one session cookie/store, so it tests concurrency against one tenant, not 500 separate merchant stores. A full acceptance test must repeat with multiple test shops/sessions and exercise the other heavy reports.

## Acceptance criteria before claiming 500 concurrent users

- 500 virtual users sustained for at least 3 minutes.
- HTTP error rate below 1%.
- Dashboard p95 response time below 5 seconds (initial cold-cache refresh tested separately).
- No repeated Shopify API throttling or GraphQL cost exhaustion.
- No database pool exhaustion, lock pileups, or missing/duplicated financial totals.
- Cloudflare daily Worker and Hyperdrive quotas remain below their limits under the expected daily request profile.
- Repeat test after a cold cache and during webhook/sync activity.

No 500-user capacity claim is made by this source change alone. A load test and a completed Workers runtime port are required.


## Background synchronization: current state and next required step

The repository already has a PostgreSQL-backed `OrderSyncJob` queue and a protected `POST /internal/sync-worker` endpoint. Shopify order webhooks enqueue work; the worker claims a bounded batch, uses a per-job lock token, paginates order line items, and records retry/failure state. This keeps webhook handlers short and avoids making every dashboard page view responsible for historical order ingestion.

This is a queue processor, not yet a Cloudflare Cron Trigger. It currently depends on the Node Shopify adapter, Node crypto, and the standard Prisma client. Do not point a Cloudflare Cron Trigger at this route until the app has a Worker-compatible entry point and database/session stack. For the existing Node deployment, invoke the protected worker endpoint from a scheduler at a modest interval and set `SYNC_WORKER_SECRET` to a random 32-byte hex secret. Never expose the secret in browser code.

## Cloudflare migration decision

Do not deploy the current `npm run build` output to Workers. The following are hard blockers, not optional performance tweaks:

- Replace `@react-router/node` streaming and the Node server entry with the React Router Cloudflare adapter/Worker entry and verify the installed React Router version's supported integration.
- Replace the Shopify Node adapter and verify Shopify OAuth/session storage on Workers. The current Prisma session storage package is not proven compatible here.
- Replace the standard Prisma client with a Workers-compatible Prisma driver adapter and bind PostgreSQL through Hyperdrive. Validate transactions, connection reuse, migrations, and session persistence in a staging Worker.
- Replace Node crypto/Buffer use in session encryption, ad-token encryption, attribution rate limiting, privacy HMACs, OAuth state generation, and internal worker authorization with Web Crypto-compatible implementations. Preserve the existing encrypted-token formats or perform an explicit, tested data migration; do not silently invalidate stored tokens.
- Move periodic queue processing to a Worker scheduled handler (or a separately deployed compatible worker) and keep the current lease/retry semantics.
- Run Shopify OAuth, webhooks, dashboard loaders/actions, ad sync, privacy workflows, and the queue processor in staging before production cutover.

A Workers migration should be done as a separate deployment target with its own verified build and staging environment. The current app remains a Node app until every item above passes.
