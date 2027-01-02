# ProfitPilot demo accounts

The demo portal lives at `/demo`. It is separate from Shopify OAuth, the `/app/*` merchant routes, Prisma merchant records, and payment processing. Both demo plans use fictional in-page sample metrics; no real store data is read or written.

## Configure the two demo accounts

Set these as **server-only** environment variables in the test deployment (Vercel Project → Settings → Environment Variables). Apply them to the Preview environment for the `test-mode-no-payments` branch:

- `DEMO_FOUNDATION_EMAIL`
- `DEMO_FOUNDATION_PASSWORD`
- `DEMO_AUTOMATE_EMAIL`
- `DEMO_AUTOMATE_PASSWORD`
- `DEMO_SESSION_SECRET`

Use two distinct email addresses, unique strong passwords, and a random session secret of at least 32 characters (for example, generate one with `openssl rand -hex 32`). Do not prefix these values with `VITE_` or expose them to client code. Redeploy the Preview deployment after setting them.

The portal intentionally refuses sign-in until **both** accounts and the signing secret are configured. Credentials are not committed to Git, displayed in the browser, or created in the live database. To rotate access, change the environment values and redeploy.

## Access levels

- **Foundation:** profit overview, attribution/campaign reporting, inventory/customer insights, basic alerts.
- **Automate:** Foundation capabilities plus forecasting, cash-flow outlook, approved-action automation preview, operational intelligence, executive reporting.

This is a sample-data demonstration, not a production user-management system. Do not use it for customer accounts or real merchant data.
