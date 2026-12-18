# Safepay recurring subscription integration

## Included in this code update
- `/billing` plan-selection page for Foundation and Automate.
- Safepay hosted recurring subscription checkout (not a one-time charge).
- Internal subscription reference persisted before redirect.
- Verified HMAC-SHA256 webhook handler at `/webhooks/safepay`.
- Idempotent webhook event storage and subscription state changes for `subscription.created`, `subscription.payment.succeeded`, `subscription.payment.failed`, and `subscription.cancelled`.
- Success page reads subscription state from the database; redirect alone never activates access.
- Homepage primary CTAs route to plan checkout, not Shopify store OAuth.

## Required setup
1. Create a Safepay sandbox merchant account.
2. In Safepay Dashboard → Subscriptions → Plans, create two monthly recurring plans (Foundation and Automate), using USD if Safepay enables USD for your merchant. Save their `plan_...` IDs.
3. Configure `.env` using `.env.example`: sandbox API secret, sandbox webhook HMAC secret, checkout host, the two plan IDs, matching displayed prices in USD cents, and a 64-character hex `SAFEPAY_WORKER_SECRET` (generate with `openssl rand -hex 32`).
4. Run `npm install`, `npx prisma generate`, and `npx prisma migrate deploy`.
5. Register `https://YOUR_DOMAIN/webhooks/safepay` in Safepay Developers → Endpoints. Subscribe to v2.0.0 events: `subscription.created`, `subscription.payment.succeeded`, `subscription.payment.failed`, and `subscription.cancelled`. Do not use `payment.succeeded` as the subscription activation event.
6. Schedule a POST request to `/internal/safepay-worker` with `Authorization: Bearer YOUR_SAFEPAY_WORKER_SECRET` (e.g. every minute) so durably stored webhook events are processed.
7. Test the complete subscription authorization and renewal lifecycle in Safepay sandbox before requesting production activation. Use live API keys and a different live HMAC secret only after Safepay approves the merchant account.

## Important limitations before production
- The existing app has Shopify embedded-app authentication, not a standalone ProfitPilot customer account system. This billing flow records the payer email and subscription, but does NOT create a secure main SaaS login or grant dashboard access. The separate customer signup/login, email verification, and verified account-to-subscription linking must be implemented before customers can access paid features. The webhook worker must also be scheduled in production for subscription status updates.
- USD recurring plans, international debit/credit card acceptance, and PKR bank settlement depend on Safepay merchant approval and the account's contract.
- Safepay plan IDs must exist in the same environment as the credentials.
- No live or sandbox transaction was executed because merchant credentials and a public HTTPS webhook endpoint were not supplied.
