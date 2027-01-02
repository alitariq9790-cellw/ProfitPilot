import type { ActionFunctionArgs, MetaFunction } from "react-router";
import { Form, redirect, useActionData } from "react-router";
import prisma from "../../db.server";
import { customerSessionCookie, hashCustomerPassword } from "../../lib/customer-auth.server";
import styles from "./styles.module.css";

export const meta: MetaFunction = () => [
  { title: "Sign up | Vexomera" },
  { name: "description", content: "Create your Vexomera account and connect your Shopify store." },
];

export async function action({ request }: ActionFunctionArgs) {
  const form = await request.formData();
  const firstName = String(form.get("firstName") || "").trim();
  const lastName = String(form.get("lastName") || "").trim();
  const email = String(form.get("email") || "").trim().toLowerCase();
  const password = String(form.get("password") || "");
  const confirmPassword = String(form.get("confirmPassword") || "");
  const plan = String(form.get("plan") || "foundation") === "automate" ? "automate" : "foundation";

  if (!firstName || firstName.length > 80 || !lastName || lastName.length > 80) return { error: "Enter your first and last name." };
  if (!/^\S+@\S+\.\S+$/.test(email) || email.length > 254) return { error: "Enter a valid email address." };
  if (password.length < 12 || password.length > 200) return { error: "Use a password between 12 and 200 characters." };
  if (password !== confirmPassword) return { error: "The passwords do not match." };

  const existing = await prisma.profitPilotUser.findUnique({ where: { email }, select: { id: true } });
  if (existing) return { error: "An account with this email already exists. Please sign in instead." };

  try {
    const user = await prisma.profitPilotUser.create({
      data: { firstName, lastName, email, passwordHash: hashCustomerPassword(password) },
      select: { id: true },
    });
    return redirect(`/billing?plan=${plan}`, { headers: { "Set-Cookie": customerSessionCookie(user.id) } });
  } catch (error) {
    console.error("Vexomera account registration failed", error);
    return { error: "We couldn't create your account. Please try again." };
  }
}

export default function AccountSignup() {
  const result = useActionData<typeof action>();
  return <main className={styles.page}>
    <header className={styles.topbar}>
      <a className={styles.brand} href="/" aria-label="Vexomera home"><span className={styles.brandMark}>V</span><span>Vexomera</span></a>
      <a className={styles.backLink} href="/account/login">Already have an account? Sign in ↗</a>
    </header>
    <section className={styles.layout}>
      <div className={styles.story}>
        <div className={styles.eyebrow}><i/> GET STARTED WITH PROFITPILOT</div>
        <h1>Make every<br/><span>margin matter.</span></h1>
        <p>Create your Vexomera account and select your plan once. You will not be asked to select it again at checkout. Secure card payments are processed by Safepay, and access activates automatically after payment confirmation.</p>
        <div className={styles.features}>
          <div><b>01</b><span><strong>Profit clarity</strong><small>Understand revenue, product costs, marketing and contribution.</small></span></div>
          <div><b>02</b><span><strong>Actionable intelligence</strong><small>Investigate inventory, customer and operational risks.</small></span></div>
          <div><b>03</b><span><strong>You stay in control</strong><small>Approve important actions before they are carried out.</small></span></div>
        </div>
      </div>
      <section className={styles.card} aria-labelledby="signup-title">
        <div className={styles.cardIcon}>P</div>
        <p className={styles.cardEyebrow}>CREATE YOUR WORKSPACE</p>
        <h2 id="signup-title">Sign up for Vexomera</h2>
        <p className={styles.intro}>Create your secure Vexomera login and select your subscription. Your Shopify store domain comes after checkout.</p>
        <div className={styles.planCard}>
          <div><span>FOUNDATION</span><strong>$239<small>/month</small></strong><p>Profit and marketing analytics for growing stores.</p></div>
          <div><span>AUTOMATE</span><strong>$549<small>/month</small></strong><p>Advanced intelligence and approval-first automation.</p></div>
        </div>
        {result?.error && <p role="alert" style={{color:"#ff9b9b",fontSize:12,lineHeight:1.6}}>{result.error}</p>}
        <Form method="post" className={styles.form}>
          <label htmlFor="signup-first-name">First name</label>
          <input id="signup-first-name" name="firstName" type="text" autoComplete="given-name" placeholder="Your first name" maxLength={80} required />
          <label htmlFor="signup-last-name">Last name</label>
          <input id="signup-last-name" name="lastName" type="text" autoComplete="family-name" placeholder="Your last name" maxLength={80} required />
          <label htmlFor="signup-email">Email address</label>
          <input id="signup-email" name="email" type="email" autoComplete="email" inputMode="email" placeholder="you@example.com" maxLength={254} required />
          <label htmlFor="signup-password">Password</label>
          <input id="signup-password" name="password" type="password" autoComplete="new-password" minLength={12} maxLength={200} placeholder="At least 12 characters" required />
          <label htmlFor="signup-confirm-password">Confirm password</label>
          <input id="signup-confirm-password" name="confirmPassword" type="password" autoComplete="new-password" minLength={12} maxLength={200} placeholder="Enter your password again" required />
          <label htmlFor="signup-plan">Choose your plan</label>
          <select id="signup-plan" name="plan" defaultValue="foundation" required>
            <option value="foundation">Foundation — $239/month</option>
            <option value="automate">Automate — $549/month</option>
          </select>
          <button className={styles.submit} type="submit">Create account and continue <span>→</span></button>
        </Form>
        <p className={styles.footnote}>Your password is encrypted with a one-way password hash. Vexomera never receives or stores your Shopify password.</p>
        <div className={styles.divider}><span>ALREADY REGISTERED?</span></div>
        <a className={styles.secondary} href="/account/login">Sign in to your account <span>↗</span></a>
      </section>
    </section>
    <footer className={styles.footer}><span>© 2026 Vexomera</span><div><a href="/billing">Pricing</a><a href="/">Home</a></div></footer>
  </main>;
}
