import type { MetaFunction } from "react-router";
import { Form } from "react-router";
import styles from "./styles.module.css";

export const meta: MetaFunction = () => [
  { title: "Sign up | ProfitPilot" },
  { name: "description", content: "Create your ProfitPilot workspace for your Shopify store." },
];

export default function AccountSignup() {
  return <main className={styles.page}>
    <header className={styles.topbar}>
      <a className={styles.brand} href="/" aria-label="ProfitPilot home"><span className={styles.brandMark}>P</span><span>profit<span className={styles.brandAccent}>pilot</span></span></a>
      <a className={styles.backLink} href="/account/login">Already have an account? Sign in ↗</a>
    </header>
    <section className={styles.layout}>
      <div className={styles.story}>
        <div className={styles.eyebrow}><i/> GET STARTED WITH PROFITPILOT</div>
        <h1>Make every<br/><span>margin matter.</span></h1>
        <p>Create your ProfitPilot workspace by securely connecting your Shopify store. Choose the plan you want to start with.</p>
        <div className={styles.features}>
          <div><b>01</b><span><strong>Profit clarity</strong><small>Understand revenue, product costs, marketing and contribution.</small></span></div>
          <div><b>02</b><span><strong>Actionable intelligence</strong><small>Investigate inventory, customer and operational risks.</small></span></div>
          <div><b>03</b><span><strong>You stay in control</strong><small>Approve important actions before they are carried out.</small></span></div>
        </div>
      </div>
      <section className={styles.card} aria-labelledby="signup-title">
        <div className={styles.cardIcon}>P</div>
        <p className={styles.cardEyebrow}>CREATE YOUR WORKSPACE</p>
        <h2 id="signup-title">Sign up for ProfitPilot</h2>
        <p className={styles.intro}>Select your intended plan, then connect your Shopify store.</p>
        <div className={styles.planCard}>
          <div><span>FOUNDATION</span><strong>$239<small>/month</small></strong><p>Profit and marketing analytics for growing stores.</p></div>
          <div><span>AUTOMATE</span><strong>$549<small>/month</small></strong><p>Advanced intelligence and approval-first automation.</p></div>
        </div>
        <Form method="post" action="/auth/login" className={styles.form}>
          <label htmlFor="signup-first-name">First name</label>
          <input id="signup-first-name" name="firstName" type="text" autoComplete="given-name" placeholder="Your first name" maxLength={80} required />
          <label htmlFor="signup-last-name">Last name</label>
          <input id="signup-last-name" name="lastName" type="text" autoComplete="family-name" placeholder="Your last name" maxLength={80} required />
          <label htmlFor="signup-email">Email address</label>
          <input id="signup-email" name="email" type="email" autoComplete="email" inputMode="email" placeholder="you@example.com" maxLength={254} required />
          <label htmlFor="signup-plan">Intended plan</label>
          <select id="signup-plan" name="plan" defaultValue="foundation" required>
            <option value="foundation">Foundation — $239/month</option>
            <option value="automate">Automate — $549/month</option>
          </select>
          <label htmlFor="signup-shop">Shopify store domain</label>
          <input id="signup-shop" name="shop" type="text" inputMode="url" autoComplete="url" autoCapitalize="none" spellCheck={false} placeholder="your-store.myshopify.com" required />
          <button className={styles.submit} type="submit">Create account with Shopify <span>→</span></button>
        </Form>
        <p className={styles.footnote}>Shopify securely verifies your store and account. Subscription checkout is currently disabled in test mode, so selecting a plan here does not start a paid subscription or charge you. Billing activation will be connected separately.</p>
        <div className={styles.divider}><span>ALREADY REGISTERED?</span></div>
        <a className={styles.secondary} href="/account/login">Sign in to your account <span>↗</span></a>
      </section>
    </section>
    <footer className={styles.footer}><span>© 2026 ProfitPilot</span><div><a href="/billing">Pricing</a><a href="/">Home</a></div></footer>
  </main>;
}
