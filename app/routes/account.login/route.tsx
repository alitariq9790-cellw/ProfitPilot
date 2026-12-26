import type { MetaFunction } from "react-router";
import styles from "./styles.module.css";

export const meta: MetaFunction = () => [
  { title: "Account sign in | ProfitPilot" },
  { name: "description", content: "Sign in to your ProfitPilot account." },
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
          <div className={styles.eyebrow}><i /> PROFITPILOT ACCOUNT ACCESS</div>
          <h1>Your business.<br /><span>Your numbers.</span></h1>
          <p>Access your ProfitPilot workspace, review your plan and keep your commerce performance in focus.</p>
          <div className={styles.features}>
            <div><b>01</b><span><strong>Your workspace</strong><small>Keep your store analytics and business reporting together.</small></span></div>
            <div><b>02</b><span><strong>Your subscription</strong><small>Manage your Foundation or Automate plan.</small></span></div>
            <div><b>03</b><span><strong>Your team</strong><small>Return to the tools and workflows you use every day.</small></span></div>
          </div>
        </div>
        <section className={styles.card} aria-labelledby="signin-title">
          <div className={styles.cardIcon}>P</div>
          <p className={styles.cardEyebrow}>ACCOUNT HOLDER SIGN IN</p>
          <h2 id="signin-title">Welcome back</h2>
          <p className={styles.intro}>Sign in with the email address associated with your ProfitPilot account.</p>
          <div className={styles.notice} role="status">
            <strong>Account sign-in is being set up</strong>
            <p>This is the dedicated account-holder sign-in page. Secure customer authentication and account creation still need to be connected before passwords can be accepted here.</p>
          </div>
          <form className={styles.form}>
            <label htmlFor="email">Email address</label>
            <input id="email" name="email" type="email" autoComplete="username" placeholder="you@company.com" disabled />
            <label htmlFor="password">Password</label>
            <input id="password" name="password" type="password" autoComplete="current-password" placeholder="Enter your password" disabled />
            <button type="button" disabled className={styles.submit}>Account sign-in coming soon <span>→</span></button>
          </form>
          <p className={styles.footnote}>New to ProfitPilot? <a href="/account/signup">Create an account</a></p><div className={styles.divider}><span>OTHER ACCESS OPTIONS</span></div>
          <a className={styles.secondary} href="/auth/login">Shopify merchant? Continue with Shopify <span>↗</span></a>
          <a className={styles.secondary} href="/demo">Explore the Foundation / Automate demo <span>↗</span></a>
          <p className={styles.footnote}>Already have a subscription? Account access will be enabled when the secure account system is connected. Your subscription and Shopify merchant authorization are separate.</p>
        </section>
      </section>
      <footer className={styles.footer}><span>© 2026 ProfitPilot</span><div><a href="/billing">Pricing</a><a href="/demo">Demo</a><a href="/">Home</a></div></footer>
    </main>
  );
}
