# Security remediation and production checklist

## Implemented in this patch
- Public attribution ingestion reads request bodies through a bounded stream (8 KiB), validates the content type and fields, and applies persistent fixed-window throttles per source/store (300 requests per source globally, 60 per source per store, and 600 per store per minute). Rate-limit keys are HMACed; raw IPs are not persisted. Configure the reverse proxy to overwrite `CF-Connecting-IP` or `X-Real-IP`; otherwise all traffic shares the `unknown` source bucket.
- Customer redaction removes order-linked records and purges all remaining shop touchpoints because Shopify customer IDs cannot be mapped safely to pixel client IDs. This is deliberately conservative and removes all attribution history for that shop on a customer-redaction request.
- Shopify session access and refresh tokens are transparently AES-256-GCM encrypted at the Prisma query boundary. Ad tokens remain encrypted with `ADS_TOKEN_ENCRYPTION_KEY`.
- Prisma schema and a fresh-database baseline now target PostgreSQL. The old SQLite migration history has been replaced; this baseline is for a NEW PostgreSQL database only. Do not point it at an existing database or discard the SQLite database before planning and testing a data migration.
- Workers accept POST only, use constant-time bearer-secret comparison, atomically claim order jobs, use per-connection 60-minute leases for ad sync, avoid exposing provider error messages, and clean expired rate-limit rows.
- `.env.example` documents required secrets.

## Required environment configuration
Set `DATABASE_URL`, `APP_ENCRYPTION_KEY` (exactly 64 hex characters), `ADS_TOKEN_ENCRYPTION_KEY` (exactly 64 hex characters), `SYNC_WORKER_SECRET`, and `ADS_SYNC_WORKER_SECRET`. Generate independent keys with `openssl rand -hex 32`. Never commit `.env`. Back up encryption keys separately; losing a key makes stored tokens unrecoverable.

## PostgreSQL migration warning
This project previously used SQLite. Create a NEW PostgreSQL database, deploy the baseline with `npx prisma migrate deploy`, then generate Prisma Client with `npx prisma generate`. If preserving existing merchant data, export and transform the SQLite data into PostgreSQL with a tested one-time migration before switching traffic. Do not run this baseline against a populated database.

## Existing Shopify sessions
The session-token encryption layer expects tokens to be encrypted. Existing plaintext sessions must be migrated before deploying this build. Before enabling the encrypted session layer, run `npm run security:encrypt-sessions` against the migrated PostgreSQL database with `APP_ENCRYPTION_KEY` set. Back up first and verify the script output. Do not mix plaintext and encrypted session rows.

## Customer privacy assessment
- No customer names, email addresses, phone numbers, or postal addresses are intentionally stored.
- Order cost snapshots contain order IDs, order names, product/variant names, quantities, costs, and timestamps. Attribution touchpoints contain pseudonymous Shopify pixel client IDs, event timestamps, URLs/referrers, campaign parameters, and order IDs. These may still be personal data or linkable data under applicable privacy laws.
- `customers/data_request` now generates a merchant-downloadable JSON export of order-linked cost snapshots and attribution events, available in the app under **Privacy & data exports** for 30 days. The customer identifier is HMACed; raw customer identity is not stored. Attribution touchpoints older than 400 days are automatically purged by the scheduled worker. It cannot associate unlinked pseudonymous pixel client IDs with a customer, and the export states this limitation. Validate the exact Shopify compliance workflow and applicable privacy-law requirements before claiming full compliance.
- `customers/redact` conservatively deletes order-linked cost records and all shop touchpoints. `shop/redact` deletes all shop-scoped records.
- Keep pixel consent gating enabled; provide a privacy notice describing attribution collection and retention.

## Dependency integrity
Run `npm install` in a network-enabled environment to generate and commit `package-lock.json`, then use `npm ci` in CI and production. Run `npm audit --omit=dev` and review every finding. This archive was prepared without registry access, so no fabricated lockfile is included.

## Remaining deployment controls
- Restrict worker endpoints at the hosting/WAF layer to the scheduler's egress IPs where possible, and rotate worker secrets periodically.
- Configure the reverse proxy to strip incoming spoofed client-IP headers and set its own trusted header.
- Use PostgreSQL backups/PITR, TLS, least-privilege database credentials, and separate staging/production databases.
- Add an operational alert for failed worker runs, expired leases, repeated 429s, webhook failures, and database connection exhaustion.
- Run `npm ci`, `npx prisma validate`, `npm run typecheck`, `npm run lint`, `npm run build`, and a live staging penetration/privacy test before production.
