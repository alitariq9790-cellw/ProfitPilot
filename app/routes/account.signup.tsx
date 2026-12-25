import type { MetaFunction } from "react-router";
import styles from "./styles.module.css";

export const meta: MetaFunction = () => [
  { title: "Create your ProfitPilot account" },
  { name: "description", content: "Choose a ProfitPilot plan and get started." },
];

export default function AccountSignup() {
  return <main className={styles.page}>
    <header className={styles.topbar}>
      <a className={styles.brand} href="/" aria-label="ProfitPilot home"><span className={styles.brandMark}>P</span><span>profit<span className={styles.brandAccent}>pilot</span></span></a>
      <a className={styles.backLink} href="/account/login">Already have an account? Sign in ↗</a>
    </header>
    <section className={styles.layout}>
      <div className={styles.story}>
        <div className={styles.eyebrow}><i/> START WITH PROFITPILOT</div>
        <h1>Make every<br/><span>margin matter.</span></h1>
        <p>Create your account, choose the workspace that fits your operation, and bring your store performance into one place.</p>
        <div className={styles.features}>
          <div><b>01</b><span><strong>Profit clarity</strong><small>Understand revenue, product costs, marketing and contribution.</small></span></div>
          <div><b>02</b><span><strong>Actionable intelligence</strong><small>Spot inventory, customer and operational risks earlier.</small></span></div>
          <div><b>03</b><span><strong>Grow with control</strong><small>Use approval-first workflows to keep important decisions in your hands.</small></span></div>
        </div>
        <a className={styles.demoLink} href="/demo">Explore the sample workspace first →</a>
      </div>
      <section className={styles.card} aria-labelledby="signup-title">
        <div className={styles.cardIcon}>P</div>
        <p className={styles.cardEyebrow}>CREATE YOUR ACCOUNT</p>
        <h2 id="signup-title">Get started</h2>
        <p className={styles.intro}>Choose a plan and enter your email to continue.</p>
        <div className={styles.planCard}>
          <div><span>FOUNDATION</span><strong>$239<small>/month</small></strong><p>Profit and marketing analytics for growing stores.</p></div>
          <div><span>AUTOMATE</span><strong>$549<small>/month</small></strong><p>Advanced intelligence and approval-first automation.</p></div>
        </div>
        <form method="post" action="/billing" className={styles.form}>
          <label htmlFor="signup-email">Work email address</label>
          <input id="signup-email" name="email" type="email" autoComplete="email" placeholder="you@company.com" required/>
          <label htmlFor="signup-plan">Choose your plan</label>
          <select id="signup-plan" name="plan" defaultValue="foundation" required>
            <option value="foundation">Foundation — $239/month</option>
            <option value="automate">Automate — $549/month</option>
          </select>
          <button className={styles.submit} type="submit">Continue to subscription setup <span>→</span></button>
        </form>
        <p className={styles.footnote}>You will only be charged after secure checkout is enabled and completed. Payments are currently disabled in test mode. This step starts subscription checkout; secure account credentials and workspace access are provisioned separately.</p>
        <div className={styles.divider}><span>ALREADY REGISTERED?</span></div>
        <a className={styles.secondary} href="/account/login">Sign in to your account <span>↗</span></a>
        <a className={styles.secondary} href="/auth/login">Connect a Shopify merchant store <span>↗</span></a>
      </section>
    </section>
    <footer className={styles.footer}><span>© 2026 ProfitPilot</span><div><a href="/billing">Pricing</a><a href="/demo">Demo</a><a href="/">Home</a></div></footer>
  </main>;
}
