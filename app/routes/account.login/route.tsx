import type { ActionFunctionArgs, LoaderFunctionArgs, MetaFunction } from "react-router";
import { Form, redirect, useActionData } from "react-router";
import prisma from "../../db.server";
import { customerSessionCookie, getCustomerUser, verifyCustomerPassword } from "../../lib/customer-auth.server";
import styles from "./styles.module.css";

export const meta: MetaFunction = () => [
  { title: "Sign in | ProfitPilot" },
  { name: "description", content: "Sign in to your ProfitPilot account." },
];

export async function loader({ request }: LoaderFunctionArgs) {
  const user = await getCustomerUser(request);
  if (user) {
    const active = await prisma.billingSubscription.findFirst({ where: { userId: user.id, status: { in: ["ACTIVE", "TRIALING"] } }, select: { id: true } });
    return redirect(active ? "/account/shopify" : "/billing");
  }
  return null;
}

export async function action({ request }: ActionFunctionArgs) {
  const form = await request.formData();
  const email = String(form.get("email") || "").trim().toLowerCase();
  const password = String(form.get("password") || "");
  if (!/^\S+@\S+\.\S+$/.test(email) || !password || password.length > 200) return { error: "Enter your email and password." };

  const user = await prisma.profitPilotUser.findUnique({ where: { email } });
  const valid = user ? verifyCustomerPassword(password, user.passwordHash) : false;
  if (!user || !valid) return { error: "Email or password is incorrect." };

  const active = await prisma.billingSubscription.findFirst({ where: { userId: user.id, status: { in: ["ACTIVE", "TRIALING"] } }, select: { id: true } });
  return redirect(active ? "/account/shopify" : "/billing", { headers: { "Set-Cookie": customerSessionCookie(user.id) } });
}

export default function AccountLogin() {
  const result = useActionData<typeof action>();
  return (
    <main className={styles.page}>
      <header className={styles.topbar}>
        <a className={styles.brand} href="/" aria-label="ProfitPilot home"><span className={styles.brandMark}>P</span><span>profit<span className={styles.brandAccent}>pilot</span></span></a>
        <a className={styles.backLink} href="/">Back to website ↗</a>
      </header>
      <section className={styles.layout}>
        <div className={styles.story}>
          <div className={styles.eyebrow}><i /> YOUR PROFIT WORKSPACE</div>
          <h1>Welcome<br /><span>back.</span></h1>
          <p>Sign in to your ProfitPilot account. After your subscription is verified, connect your Shopify store securely.</p>
          <div className={styles.features}>
            <div><b>01</b><span><strong>Your account, your password</strong><small>ProfitPilot securely verifies your account password.</small></span></div>
            <div><b>02</b><span><strong>Shopify authorization</strong><small>Shopify handles store permissions separately.</small></span></div>
            <div><b>03</b><span><strong>Protected access</strong><small>Only an active, verified subscription can connect a store.</small></span></div>
          </div>
        </div>
        <section className={styles.card} aria-labelledby="signin-title">
          <div className={styles.cardIcon}>P</div>
          <p className={styles.cardEyebrow}>PROFITPILOT ACCOUNT</p>
          <h2 id="signin-title">Sign in to ProfitPilot</h2>
          <p className={styles.intro}>Use the email address and password you chose when creating your account.</p>
          {result?.error && <p role="alert" style={{color:"#ff9b9b",fontSize:12,lineHeight:1.6}}>{result.error}</p>}
          <Form method="post" className={styles.form}>
            <label htmlFor="email">Email address</label>
            <input id="email" name="email" type="email" inputMode="email" autoComplete="username" placeholder="you@example.com" required />
            <label htmlFor="password">Password</label>
            <input id="password" name="password" type="password" autoComplete="current-password" required />
            <button type="submit" className={styles.submit}>Sign in securely <span>→</span></button>
          </Form>
          <div className={styles.divider}><span>NEW TO PROFITPILOT?</span></div>
          <a className={styles.secondary} href="/account/signup">Create your account <span>↗</span></a>
          <a className={styles.secondary} href="/billing">View Foundation and Automate plans <span>↗</span></a>
          <p className={styles.footnote}>This is your ProfitPilot password, not your Shopify password.</p>
        </section>
      </section>
      <footer className={styles.footer}><span>© 2026 ProfitPilot</span><div><a href="/billing">Pricing</a><a href="/">Home</a></div></footer>
    </main>
  );
}
