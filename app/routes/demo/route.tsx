import { createHmac, timingSafeEqual } from "node:crypto";
import type { ActionFunctionArgs, LoaderFunctionArgs, MetaFunction } from "react-router";
import { Form, redirect, useActionData, useLoaderData } from "react-router";
import styles from "./styles.module.css";

const COOKIE = "profitpilot_demo";
const SESSION_SECONDS = 8 * 60 * 60;

type DemoAccount = { id: "foundation" | "automate"; email: string; password: string; plan: string };
type DemoSession = { account: DemoAccount["id"]; exp: number };

export const meta: MetaFunction = () => [{ title: "ProfitPilot Demo Workspace" }];

function configuredAccounts(): DemoAccount[] {
  const accounts: DemoAccount[] = [
    { id: "foundation", email: process.env.DEMO_FOUNDATION_EMAIL ?? "", password: process.env.DEMO_FOUNDATION_PASSWORD ?? "", plan: "Foundation" },
    { id: "automate", email: process.env.DEMO_AUTOMATE_EMAIL ?? "", password: process.env.DEMO_AUTOMATE_PASSWORD ?? "", plan: "Automate" },
  ];
  return accounts.filter((account) => Boolean(account.email.trim() && account.password));
}

function digest(value: string) {
  return createHmac("sha256", "profitpilot-demo-credential-check").update(value).digest();
}
function safeEqual(left: string, right: string) {
  return timingSafeEqual(digest(left), digest(right));
}
function sign(value: string, secret: string) {
  return createHmac("sha256", secret).update(value).digest("base64url");
}
function cookieHeader(value: string, request: Request, maxAge: number) {
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  return `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}
function readSession(request: Request): DemoSession | null {
  const secret = process.env.DEMO_SESSION_SECRET;
  if (!secret || secret.length < 32) return null;
  const raw = request.headers.get("Cookie")?.split(";").map((part) => part.trim()).find((part) => part.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
  if (!raw) return null;
  const [payload, signature] = raw.split(".");
  if (!payload || !signature || !safeEqual(sign(payload, secret), signature)) return null;
  try {
    const session = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as DemoSession;
    if (!["foundation", "automate"].includes(session.account) || !Number.isFinite(session.exp) || session.exp <= Date.now()) return null;
    return session;
  } catch {
    return null;
  }
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const session = readSession(request);
  const account = session ? configuredAccounts().find((item) => item.id === session.account) : null;
  return { account: account ? { id: account.id, email: account.email, plan: account.plan } : null, configured: configuredAccounts().length === 2 && Boolean(process.env.DEMO_SESSION_SECRET && process.env.DEMO_SESSION_SECRET.length >= 32) };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const form = await request.formData();
  if (form.get("intent") === "logout") {
    return redirect("/demo", { headers: { "Set-Cookie": cookieHeader("", request, 0) } });
  }

  const email = String(form.get("email") ?? "").trim().toLowerCase();
  const password = String(form.get("password") ?? "");
  const account = configuredAccounts().find((item) => safeEqual(item.email.toLowerCase(), email) && safeEqual(item.password, password));
  const secret = process.env.DEMO_SESSION_SECRET;
  if (!account || !secret || secret.length < 32 || configuredAccounts().length !== 2) {
    return { error: "Demo access is unavailable or the email/password is incorrect. Check the test deployment configuration." };
  }

  const payload = Buffer.from(JSON.stringify({ account: account.id, exp: Date.now() + SESSION_SECONDS * 1000 } satisfies DemoSession)).toString("base64url");
  const value = `${payload}.${sign(payload, secret)}`;
  return redirect("/demo", { headers: { "Set-Cookie": cookieHeader(value, request, SESSION_SECONDS) } });
};

const metrics = [
  { label: "Net sales", value: "$84,290", note: "Illustrative sample" },
  { label: "Product costs", value: "$29,480", note: "Illustrative sample" },
  { label: "Marketing spend", value: "$18,420", note: "Illustrative sample" },
  { label: "Contribution", value: "$26,170", note: "Before unrecorded overhead" },
];

export default function DemoWorkspace() {
  const data = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  if (!data.account) {
    return <main className={styles.page}><header className={styles.header}><a href="/" className={styles.brand}><span className={styles.mark}>P</span>profit<span>pilot</span></a><a href="/auth/login">Shopify merchant sign in ↗</a></header>
      <section className={styles.loginLayout}><div><p className={styles.eyebrow}>SANDBOX ACCESS</p><h1>Explore ProfitPilot<br/><span>without a store.</span></h1><p className={styles.intro}>Choose a dedicated Foundation or Automate demo account. Both use isolated sample data and never connect to a real Shopify store or payment method.</p><ul><li>Separate demo-only access</li><li>No Shopify authorization or card required</li><li>Sample metrics are clearly labelled</li></ul></div>
      <div className={styles.card}><p className={styles.eyebrow}>DEMO SIGN IN</p><h2>Open your workspace</h2><p className={styles.muted}>Use the credentials configured for your demo account.</p><Form method="post" className={styles.form}><label htmlFor="email">Email address</label><input id="email" name="email" type="email" autoComplete="username" required placeholder="demo@example.com"/><label htmlFor="password">Password</label><input id="password" name="password" type="password" autoComplete="current-password" required placeholder="Your demo password"/>{actionData?.error ? <p className={styles.error} role="alert">{actionData.error}</p> : null}<button type="submit">Sign in to demo →</button></Form>
      {!data.configured ? <p className={styles.notice}>Demo accounts are not activated yet. The test deployment needs both account email/password pairs and a 32-character session secret configured as server-only environment variables.</p> : <p className={styles.muted}>Foundation and Automate accounts are ready for sign-in.</p>}</div></section>
      <footer className={styles.footer}>Demo access is separate from Shopify merchant authorization.</footer></main>;
  }

  const isAutomate = data.account.id === "automate";
  return <main className={styles.workspace}><header className={styles.dashHeader}><a href="/" className={styles.brand}><span className={styles.mark}>P</span>profit<span>pilot</span></a><div><span className={styles.plan}>{data.account.plan} demo</span><span className={styles.email}>{data.account.email}</span><Form method="post"><button className={styles.logout} name="intent" value="logout">Sign out</button></Form></div></header>
    <section className={styles.dashIntro}><p className={styles.eyebrow}>DEMO WORKSPACE · SAMPLE DATA ONLY</p><h1>Business overview</h1><p>Explore the ProfitPilot {data.account.plan} experience using an isolated illustrative ecommerce dataset.</p><div className={styles.warning}>DEMO DATA — NOT CONNECTED TO A LIVE STORE. Figures are fictional and do not represent actual merchant performance.</div></section>
    <section className={styles.metrics}>{metrics.map((metric) => <article className={styles.metric} key={metric.label}><span>{metric.label}</span><strong>{metric.value}</strong><small>{metric.note}</small></article>)}</section>
    <section className={styles.lower}><article className={styles.panel}><p className={styles.eyebrow}>WORKSPACE ACCESS</p><h2>{isAutomate ? "Automate plan preview" : "Foundation plan preview"}</h2><ul>{(isAutomate ? ["Profit and marketing analytics","Forecasting and cash-flow outlook","Approved-action automation preview","Returns, supplier and chargeback intelligence","Executive reporting and alerts"] : ["Profit and marketing analytics","Revenue, cost and contribution overview","Attribution and campaign reporting","Inventory and customer insights","Basic alerts and reporting"]).map((item) => <li key={item}>{item}</li>)}</ul></article><article className={styles.panel}><p className={styles.eyebrow}>SAMPLE PERFORMANCE</p><h2>Revenue vs. spend</h2><div className={styles.barRow}><span>Revenue</span><div><i style={{width:"100%"}}/></div><b>$84.3k</b></div><div className={styles.barRow}><span>Ad spend</span><div><i style={{width:"22%"}}/></div><b>$18.4k</b></div><div className={styles.barRow}><span>Contribution</span><div><i style={{width:"31%"}}/></div><b>$26.2k</b></div><p className={styles.muted}>Illustrative sample values only. Not a reconciled profit statement.</p></article></section>
    <footer className={styles.footer}>This sandbox does not read or write Shopify, billing, inventory, or marketing accounts.</footer></main>;
}
