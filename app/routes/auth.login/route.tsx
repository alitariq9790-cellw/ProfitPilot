import { useState } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Form, useActionData, useLoaderData } from "react-router";

import { login } from "../../shopify.server";
import { requireActiveCustomer } from "../../lib/customer-auth.server";
import { redirect } from "react-router";
import { loginErrorMessage } from "./error.server";
import styles from "./styles.module.css";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { user, subscription } = await requireActiveCustomer(request);
  if (!user) return redirect("/account/login");
  if (!subscription) return redirect("/billing");
  const errors = loginErrorMessage(await login(request));
  return { errors };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { user, subscription } = await requireActiveCustomer(request);
  if (!user) return redirect("/account/login");
  if (!subscription) return redirect("/billing");
  const errors = loginErrorMessage(await login(request));
  return { errors };
};

export default function Auth() {
  const loaderData = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const [shop, setShop] = useState("");
  const { errors } = actionData || loaderData;

  return (
    <main className={styles.page}>
      <div className={styles.topbar}>
        <a className={styles.brand} href="/" aria-label="ProfitPilot home">
          <span className={styles.brandMark}>P</span>
          <span>profit<span className={styles.brandAccent}>pilot</span></span>
        </a>
        <a className={styles.backLink} href="/">Back to website <span aria-hidden="true">↗</span></a>
      </div>

      <section className={styles.layout}>
        <div className={styles.story}>
          <div className={styles.eyebrow}><span /> YOUR PROFIT WORKSPACE</div>
          <h1>Good to have<br /><span>you back.</span></h1>
          <p>Sign in securely with your Shopify store to review performance, understand costs and make your next growth decision.</p>
          <div className={styles.points}>
            <div><span>01</span><p><b>Your store stays yours</b><small>Shopify handles merchant authorization.</small></p></div>
            <div><span>02</span><p><b>One view of performance</b><small>Bring sales, costs and marketing into focus.</small></p></div>
            <div><span>03</span><p><b>Decisions with context</b><small>See data coverage and measurement limits.</small></p></div>
          </div>
          <div className={styles.note}><span aria-hidden="true">✦</span> Clearer numbers. More confident decisions.</div>
        </div>

        <div className={styles.card}>
          <div className={styles.cardIcon} aria-hidden="true">↗</div>
          <p className={styles.cardEyebrow}>MERCHANT ACCESS</p>
          <h2>Sign in to ProfitPilot</h2>
          <p className={styles.cardIntro}>Enter your Shopify store address. We'll take you to Shopify to securely approve access.</p>
          <Form method="post" className={styles.form}>
            <label htmlFor="shop">Shopify store domain</label>
            <div className={styles.inputWrap}>
              <span aria-hidden="true">⌂</span>
              <input
                id="shop"
                name="shop"
                type="text"
                inputMode="url"
                autoComplete="url"
                autoCapitalize="none"
                spellCheck={false}
                placeholder="your-store.myshopify.com"
                value={shop}
                onChange={(event) => setShop(event.currentTarget.value)}
                aria-invalid={Boolean(errors.shop)}
                aria-describedby={errors.shop ? "shop-error" : "shop-help"}
                required
              />
            </div>
            {errors.shop ? <p className={styles.error} id="shop-error" role="alert">{errors.shop}</p> : <p className={styles.help} id="shop-help">Use your permanent .myshopify.com address.</p>}
            <button type="submit" className={styles.submit}>Continue with Shopify <span aria-hidden="true">→</span></button>
          </Form>
          <div className={styles.divider}><span>SECURE SHOPIFY AUTHORIZATION</span></div>
          <p className={styles.security}><span aria-hidden="true">▣</span> Your password is never shared with ProfitPilot. Shopify manages the sign-in and permission process.</p>
          <p className={styles.signup}>Have a ProfitPilot account? <a href="/account/login">Account-holder sign in</a></p><p className={styles.signup}>New to ProfitPilot? <a href="/billing">Explore plans</a></p>
        </div>
      </section>
      <footer className={styles.footer}><span>© 2026 ProfitPilot</span><div><a href="/billing">Pricing</a><a href="/">Home</a></div></footer>
    </main>
  );
}
