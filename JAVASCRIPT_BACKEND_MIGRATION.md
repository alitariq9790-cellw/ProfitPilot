# JavaScript Backend Migration

## Status: Phase 1 started — not production-switched

The existing application is a TypeScript React Router 7 / Shopify Node application. A safe migration must not replace the live entry points until each integration has been converted and verified.

A dedicated branch, `javascript-backend-migration`, is used so the current `main` branch remains unchanged.

## Target

- Backend modules and server routes: plain JavaScript (`.js`).
- React UI may remain JSX (`.jsx`) where required; this is not a backend-language blocker.
- Preserve PostgreSQL data, Prisma schema, existing encrypted session-token format, and current integrations.
- Cloudflare Workers compatibility is a separate runtime migration: JavaScript alone does not make Node-only Shopify adapters, Prisma drivers, streams, or Node crypto compatible.

## Migration sequence

1. **Crypto compatibility:** introduce Web Crypto AES-GCM helpers that preserve the current `enc:v1:<iv>:<tag>:<ciphertext>` format. Verify round-trip and compatibility against existing Node-crypto ciphertext before changing session storage.
2. **Database layer:** replace the TypeScript Prisma wrapper with a JavaScript module; decide and test the supported database driver for the selected runtime.
3. **Shopify server/auth:** replace Node adapter and Prisma session storage only after confirming a supported JavaScript/Workers adapter and preserving OAuth, webhook, and session behavior.
4. **Server routes and integrations:** migrate API routes and service modules in small groups, preserving Shopify, WooCommerce, eBay, Meta Ads, billing, privacy webhooks, and Autopilot behavior.
5. **Runtime and jobs:** replace Node streaming/entry handling, environment access, scheduled work, and queues for the chosen deployment runtime.
6. **Verification:** install dependencies, run build/type/lint/security checks, unit tests, OAuth/webhook tests, database migration checks, and integration/load tests before switching production.

## Current additions

- JavaScript crypto and server helper modules are being introduced alongside the TypeScript originals.
- `scripts/transpile-typescript-module.mjs` provides a repeatable TypeScript-to-JavaScript transpilation step using the project's TypeScript compiler.
- Run `npm run migrate:ebay-js` in a local checkout after installing dependencies to generate `app/lib/ebay.server.js` from the existing eBay module. This is a conversion aid, not a verification step; inspect the output and run tests before changing imports.
- Added `app/lib/ebay.server.js` and `app/lib/ad-platforms.server.js` alongside the TypeScript originals.
- Switched the eBay OAuth start/callback, eBay dashboard, Ads dashboard, and Ads sync worker routes to import the `.js` modules.
- The route files themselves remain `.tsx` (TypeScript/JSX); this round switches their backend service imports, not the whole route layer.
- These changes have not yet passed a full dependency install, build, database validation, or live provider tests.

## Safety rules

- Do not delete or overwrite the existing TypeScript backend during the migration.
- Do not change production deployment settings or point Cloudflare at this branch until the migration and tests pass.
- Do not claim an integration is working based only on source conversion.
- Keep `main` deployable and use a pull request for review when the migration is ready.
