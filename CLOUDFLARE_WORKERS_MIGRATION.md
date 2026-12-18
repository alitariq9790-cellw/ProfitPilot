# ProfitPilot Cloudflare Workers migration

This is an isolated deployment experiment. It does not change the main branch or the existing Node deployment.

## Prepared in this branch

- Cloudflare Vite plugin and Wrangler tooling.
- React Router Worker entrypoint.
- Web Streams-based React server rendering.
- Wrangler asset and Worker configuration.
- Node compatibility flags for dependencies that still use supported Node APIs.

## Blocking work before production

1. Database: the app currently uses Prisma 6 with PostgreSQL and a module-level Prisma singleton. Workers deployment needs a supported Hyperdrive/Prisma driver-adapter setup and request-aware database initialization. No production Hyperdrive binding is configured here.
2. Shopify SDK: the existing Shopify server module imports the Node adapter. Authentication, sessions, webhooks and document headers must be tested in the Workers runtime. Node compatibility flags do not guarantee this SDK path works.
3. Secrets: Shopify credentials, app URL, scopes, database connection and APP_ENCRYPTION_KEY must be configured as Worker secrets/vars, never committed.
4. Integrations: validate Meta/eBay OAuth, Shopify webhooks, PDF generation, queue workers and all Node-specific packages.
5. Data safety: do not connect production data until migrations, encrypted token compatibility, rollback and integration tests pass.

## Commands

- `npm run dev`: local Vite/Workers development.
- `npm run build`: production build.
- `npm run cf-typegen`: generate Wrangler types.
- `npm run deploy`: build and deploy only after all required bindings and secrets are configured.

## Status

Scaffolding only. No successful Workers deployment, live database connection, Shopify OAuth test or production validation is claimed.
