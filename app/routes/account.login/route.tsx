import type { MetaFunction } from "react-router";
import { Form } from "react-router";
import styles from "./styles.module.css";

export const meta: MetaFunction = () => [
  { title: "Sign in | ProfitPilot" },
  { name: "description", content: "Sign in securely to ProfitPilot with your Shopify store." },
];

export default function AccountLogin() {
  return (
    <main className={styles.page}>
      <header className={styles.topbar}>
        <a className={styles.brand} href="/" aria-label="ProfitPilot home"><span className={styles.brandMark}>P</span><span>profit<span className={styles.brandAccent}>pilot</span></span></a>
        <a className={styles.backLink} href="/">Back to website ↗</a>
      </header>
      <section className={styles.layout}>
        <div className={styles.story}>
          <div className={styles.eyebrow}><i /> SECURE MERCHANT ACCESS</div>
          <h1>Welcome<br /><span>back.</span></h1>
          <p>Sign in to your ProfitPilot workspace using the Shopify store connected to your account. Shopify securely handles merchant authorization.</p>
          <div className={styles.features}>
            <div><b>01</b><span><strong>Secure sign-in</strong><small>Your Shopify password is never shared with ProfitPilot.</small></span></div>
            <div><b>02</b><span><strong>Your workspace</strong><small>Return to your store analytics and business reporting.</small></span></div>
            <div><b>03</b><span><strong>Store permissions</strong><small>You control the access granted to the app through Shopify.</small></span></div>
          </div>
        </div>
        <section className={styles.card} aria-labelledby="signin-title">
          <div className={styles.cardIcon}>P</div>
          <p className={styles.cardEyebrow}>PROFITPILOT ACCOUNT</p>
          <h2 id="signin-title">Sign in to your store</h2>
          <p className={styles.intro}>Enter the permanent Shopify domain linked to your ProfitPilot account.</p>
          <Form method="post" action="/auth/login" className={styles.form}>
            <label htmlFor="shop">Shopify store domain</label>
            <input id="shop" name="shop" type="text" inputMode="url" autoComplete="url" autoCapitalize="none" spellCheck={false} placeholder="your-store.myshopify.com" required />
            <p className={styles.footnote}>Use your permanent .myshopify.com address. Shopify will verify your identity.</p>
            <button type="submit" className={styles.submit}>Continue securely with Shopify <span>→</span></button>
          </Form>
          <div className={styles.divider}><span>NEW TO PROFITPILOT?</span></div>
          <a className={styles.secondary} href="/account/signup">Create your account <span>↗</span></a>
          <a className={styles.secondary} href="/billing">View Foundation and Automate plans <span>↗</span></a>
        </section>
      </section>
      <footer className={styles.footer}><span>© 2026 ProfitPilot</span><div><a href="/billing">Pricing</a><a href="/">Home</a></div></footer>
    </main>
  );
}
