import { createHmac, timingSafeEqual } from "node:crypto";
import type { ActionFunctionArgs, LoaderFunctionArgs, MetaFunction } from "react-router";
import { Form, redirect, useActionData, useLoaderData } from "react-router";
import styles from "./styles.module.css";

const COOKIE = "profitpilot_demo";
const THEME_COOKIE = "profitpilot_demo_theme";
const SESSION_SECONDS = 8 * 60 * 60;

type DemoAccount = { id: "foundation" | "automate"; email: string; password: string; plan: string };
type DemoSession = { account: DemoAccount["id"]; exp: number };

export const meta: MetaFunction = () => [{ title: "ProfitPilot Demo Workspace" }];

function configuredAccounts(): DemoAccount[] {
  const accounts: DemoAccount[] = [
    { id: "foundation", email: process.env.DEMO_FOUNDATION_USERNAME ?? process.env.DEMO_FOUNDATION_EMAIL ?? "", password: process.env.DEMO_FOUNDATION_PASSWORD ?? "", plan: "Foundation" },
    { id: "automate", email: process.env.DEMO_AUTOMATE_USERNAME ?? process.env.DEMO_AUTOMATE_EMAIL ?? "", password: process.env.DEMO_AUTOMATE_PASSWORD ?? "", plan: "Automate" },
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
  const theme = request.headers.get("Cookie")?.split(";").map((part) => part.trim()).find((part) => part.startsWith(`${THEME_COOKIE}=`))?.slice(THEME_COOKIE.length + 1) === "dark" ? "dark" : "light";
  return { theme, account: account ? { id: account.id, email: account.email, plan: account.plan } : null, configured: configuredAccounts().length === 2 && Boolean(process.env.DEMO_SESSION_SECRET && process.env.DEMO_SESSION_SECRET.length >= 32), geminiConfigured: Boolean(process.env.GEMINI_API_KEY), geminiModel: process.env.GEMINI_MODEL || "gemini-2.5-flash-lite" };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const form = await request.formData();
  if (form.get("intent") === "gemini") {
    if (!readSession(request)) return { geminiError: "Your demo session has expired. Please sign in again." };
    const question = String(form.get("question") ?? "").trim().slice(0, 500);
    if (!question) return { geminiError: "Enter a question for ProfitPilot AI." };
    const apiKey = process.env.GEMINI_API_KEY;
    const model = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
    if (!apiKey) return { geminiError: "ProfitPilot AI is not configured on this Preview deployment. Check the AI provider key in the Preview environment and redeploy." };
    const sampleStore = {
      notice: "Fictional demo data only; not connected to Shopify, Meta or Google.",
      currency: "USD", period: "Illustrative last 30 days",
      netSales: 84290, orders: 1246, productCosts: 29480, marketingSpend: 18420,
      channels: [{ name: "Meta Ads", spend: 9840, attributedSales: 31420 }, { name: "Google Ads", spend: 5620, attributedSales: 22180 }, { name: "TikTok Ads", spend: 2960, attributedSales: 10740 }],
      shippingFeesAndRefunds: 10220, estimatedContributionProfit: 26170, contributionMarginPercent: 31.1,
      inventoryAlerts: [{ product: "Travel Bottle 750ml", stockOnHand: 42, daysCover: 6, suggestedReorderUnits: 120 }, { product: "Organizer Set", stockOnHand: 68, daysCover: 11 }],
      customerSignals: { firstTimeOrders: 752, returningOrders: 494, repeatPurchaseRatePercent: 28.6 },
      limitations: ["Sample metrics are fictional.", "Profit excludes unrecorded overhead and tax.", "Channel-attributed sales are not incremental revenue and must not be added to net sales."]
    };
    try {
      const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
        method: "POST", signal: AbortSignal.timeout(30000),
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: "You are ProfitPilot's ecommerce growth analyst. Analyze only the supplied fictional demo data. Clearly label it sample data. Separate observed values from hypotheses. Do not invent data, claim causality, present ad-attributed sales as incremental, or claim to execute actions. Structure the answer: diagnosis, evidence and calculations, three prioritized actions with risks, and missing data needed for a real recommendation." }] },
          contents: [{ role: "user", parts: [{ text: `Question: ${question}\n\nFictional sample store data:\n${JSON.stringify(sampleStore)}` }] }],
          generationConfig: { temperature: 0.25, maxOutputTokens: 1100 }
        })
      });
      if (!response.ok) {
        const raw = await response.text();
        let detail = "";
        try { detail = String(JSON.parse(raw)?.error?.message || "").slice(0, 220); } catch { /* ignore */ }
        const hint = response.status === 401 || response.status === 403 ? " Check the AI provider key and API access."
          : response.status === 404 ? ` Check whether model ${model} is available to this key.`
          : response.status === 429 ? " AI provider quota or rate limit was reached."
          : " Check ProfitPilot AI configuration and try again.";
        console.error("ProfitPilot demo Gemini request failed:", response.status, raw.slice(0, 400));
        return { geminiError: (detail || "ProfitPilot AI could not complete the request.") + hint };
      }
      const result = await response.json() as any;
      const answer = (result.candidates?.[0]?.content?.parts ?? []).map((part: any) => typeof part.text === "string" ? part.text : "").filter(Boolean).join("\n").trim();
      if (!answer) return { geminiError: "ProfitPilot AI returned an empty answer. Please try again." };
      return { geminiAnswer: answer, geminiModel: model };
    } catch (error) {
      console.error("ProfitPilot demo Gemini request failed:", error);
      return { geminiError: "ProfitPilot AI timed out or could not connect. Please try again." };
    }
  }
  if (form.get("intent") === "theme") {
    const theme = form.get("theme") === "dark" ? "dark" : "light";
    const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
    return redirect("/demo", { headers: { "Set-Cookie": `${THEME_COOKIE}=${theme}; Path=/; SameSite=Lax; Max-Age=31536000${secure}` } });
  }
  if (form.get("intent") === "logout") {
    return redirect("/demo", { headers: { "Set-Cookie": cookieHeader("", request, 0) } });
  }

  const email = String(form.get("username") ?? "").trim().toLowerCase();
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
      <div className={styles.card}><p className={styles.eyebrow}>DEMO SIGN IN</p><h2>Open your workspace</h2><p className={styles.muted}>Use the credentials configured for your demo account.</p><Form method="post" className={styles.form}><label htmlFor="username">Username</label><input id="username" name="username" type="text" autoComplete="username" autoCapitalize="none" spellCheck={false} required placeholder="Your demo username"/><label htmlFor="password">Password</label><input id="password" name="password" type="password" autoComplete="current-password" required placeholder="Your demo password"/>{actionData?.error ? <p className={styles.error} role="alert">{actionData.error}</p> : null}<button type="submit">Sign in to demo →</button></Form>
      {!data.configured ? <p className={styles.notice}>Demo accounts are not activated yet. The test deployment needs both account username/password pairs and a 32-character session secret configured as server-only environment variables.</p> : <p className={styles.muted}>Foundation and Automate accounts are ready for sign-in.</p>}</div></section>
      <footer className={styles.footer}>Demo access is separate from Shopify merchant authorization.</footer></main>;
  }

  const isAutomate = data.account.id === "automate";
  const channels = [
    { name: "Meta Ads", spend: "$9,840", sales: "$31,420", roas: "3.19x", cac: "$24.60", share: 54 },
    { name: "Google Ads", spend: "$5,620", sales: "$22,180", roas: "3.95x", cac: "$19.80", share: 31 },
    { name: "TikTok Ads", spend: "$2,960", sales: "$10,740", roas: "3.63x", cac: "$28.40", share: 16 },
  ];
  const campaigns = [
    { name: "Prospecting · Broad", channel: "Meta", spend: "$4,280", revenue: "$13,760", roas: "3.21x", status: "Scaling" },
    { name: "Retargeting · 30 day", channel: "Meta", spend: "$2,110", revenue: "$9,420", roas: "4.47x", status: "Healthy" },
    { name: "Shopping · Core SKUs", channel: "Google", spend: "$3,460", revenue: "$15,880", roas: "4.59x", status: "Healthy" },
    { name: "Brand search", channel: "Google", spend: "$1,240", revenue: "$6,300", roas: "5.08x", status: "Monitor" },
    { name: "Creator Spark Ads", channel: "TikTok", spend: "$1,780", revenue: "$6,140", roas: "3.45x", status: "Testing" },
  ];
  const products = [
    { sku: "CORE-001", name: "Everyday Carry Pack", stock: 184, days: 23, cost: "$8,280", status: "Healthy" },
    { sku: "CORE-014", name: "Travel Bottle 750ml", stock: 42, days: 6, cost: "$1,260", status: "Reorder now" },
    { sku: "CORE-022", name: "Organizer Set", stock: 68, days: 11, cost: "$2,040", status: "Low stock" },
    { sku: "CORE-031", name: "Compact Sling", stock: 210, days: 34, cost: "$6,300", status: "Healthy" },
  ];
  const orders = [
    { id: "#PP-10842", customer: "Jordan M.", total: "$148.00", cogs: "$46.20", shipping: "$8.40", contribution: "$51.10", status: "Profitable" },
    { id: "#PP-10841", customer: "Taylor R.", total: "$92.00", cogs: "$31.00", shipping: "$7.20", contribution: "$28.60", status: "Profitable" },
    { id: "#PP-10840", customer: "Alex K.", total: "$214.00", cogs: "$82.00", shipping: "$12.50", contribution: "$61.30", status: "Review" },
    { id: "#PP-10839", customer: "Morgan S.", total: "$64.00", cogs: "$29.50", shipping: "$6.80", contribution: "$14.10", status: "Profitable" },
  ];
  const trend = [
    { day: "Mon", sales: 68, spend: 32 }, { day: "Tue", sales: 76, spend: 36 },
    { day: "Wed", sales: 61, spend: 34 }, { day: "Thu", sales: 88, spend: 41 },
    { day: "Fri", sales: 82, spend: 39 }, { day: "Sat", sales: 96, spend: 44 },
    { day: "Sun", sales: 100, spend: 46 },
  ];
  const alerts = [
    { level: "warning", title: "Travel Bottle stock cover is 6 days", detail: "Estimated 14-day demand exceeds available stock. Review the suggested reorder quantity of 120 units." },
    { level: "good", title: "Google Shopping is above target ROAS", detail: "Current sample ROAS is 4.59x against a 3.0x target. Check margin before increasing budget." },
    { level: "warning", title: "3 orders need margin review", detail: "Shipping and discount costs put contribution below the sample threshold." },
  ];
  const money = (value: string) => value;
  return <main className={`${styles.workspace} ${data.theme === "dark" ? styles.darkMode : ""}`}>
    <header className={styles.dashHeader}><a href="/" className={styles.brand}><span className={styles.mark}>P</span>profit<span>pilot</span></a><div><span className={styles.plan}>{data.account.plan} demo</span><span className={styles.email}>{data.account.email}</span><Form method="post" className={styles.themeForm}><input type="hidden" name="intent" value="theme"/><input type="hidden" name="theme" value={data.theme === "dark" ? "light" : "dark"}/><button className={styles.themeToggle} type="submit" aria-label={`Switch to ${data.theme === "dark" ? "light" : "dark"} mode`}>{data.theme === "dark" ? "☀ Light mode" : "☾ Dark mode"}</button></Form><Form method="post"><button className={styles.logout} name="intent" value="logout">Sign out</button></Form></div></header>
    <nav aria-label="Dashboard tabs" className={styles.demoNav}><a href="#overview">Overview</a><a href="#profit">Profit</a><a href="#marketing">Marketing</a><a href="#attribution">Attribution</a><a href="#products">Products</a><a href="#inventory">Inventory</a><a href="#customers">Customers</a><a href="#expenses">Expenses</a><a href="#operations">Operations</a><a href="#gemini-ai">ProfitPilot AI</a><a href="#automation">AI actions</a><a href="#differentiators">Profit intelligence</a><a href="#profit-protection">Profit protection</a><a href="#digital-twin">Business twin</a><a href="#exit-readiness">Exit readiness</a><a href="#risk-opportunity">Risk & opportunities</a></nav>
    <div className={styles.demoNotice}>DEMO ENVIRONMENT · Fictional sample records · No live store, ad account, payment or inventory connection</div>
    <section id="overview" className={styles.dashIntro}><div className={styles.headingRow}><div><p className={styles.eyebrow}>STORE PERFORMANCE · LAST 30 DAYS</p><h1>Business overview</h1><p>Sample ecommerce store · USD · Dec 1–30, 2026</p></div><span className={styles.liveBadge}>Sample data</span></div><div className={styles.warning}>These are illustrative figures designed to demonstrate the product. They are not actual merchant results or audited financial statements.</div></section>
    <section className={styles.metrics} aria-label="Clickable key performance metrics">
      {[
        ["Net sales","$84,290","+12.8% vs prior period","Sum of completed order sales after discounts and refunds in the sample period.","Order records: #PP-10842 $148 · #PP-10841 $92 · #PP-10840 $214 · #PP-10839 $64. These four examples are a small sample, not the full total."],
        ["Orders","1,246","+9.4% vs prior period","Count of orders in the 30-day sample reporting window.","Order mix: 752 first-time orders + 494 returning-customer orders = 1,246 total."],
        ["Contribution profit","$26,170","+8.2% vs prior period","Net sales less product costs, paid marketing, shipping, payment processing, refunds and discounts.","Bridge: $84,290 sales − $29,480 COGS − $18,420 marketing − $10,220 other variable costs = $26,170."],
        ["Contribution margin","31.1%","+1.4 pts vs prior period","Contribution profit ÷ net sales × 100.","Calculation: $26,170 ÷ $84,290 × 100 ≈ 31.1%. Excludes unrecorded overhead and tax."],
        ["Marketing spend","$18,420","+6.1% vs prior period","Sum of the sample Meta, Google and TikTok paid-media costs.","Meta $9,840 + Google $5,620 + TikTok $2,960 = $18,420. Imported spend is illustrative."],
        ["Blended MER","4.58x","+0.3x vs prior period","Net sales ÷ marketing spend; this is a blended efficiency ratio, not channel ROAS.","Calculation: $84,290 ÷ $18,420 ≈ 4.58x. It does not prove incremental ad impact."],
        ["New customers","752","+11.2% vs prior period","Count of first-time customer orders/customers in the sample summary.","Customer mix: 752 first-time and 494 returning-customer orders. Customer identity coverage can affect real-store counts."],
        ["Refund rate","4.2%","−0.6 pts vs prior period","Illustrative refunded-order rate for the sample period.","Refunded order value is $3,540 in the sales-quality panel. Rate basis and timing should be reconciled to Shopify refunds in a live store."]
      ].map(([label,value,note,formula,records])=><details className={styles.metricDetail} key={label}><summary className={styles.metric}><span>{label}</span><strong>{value}</strong><small>{note}</small><em>View calculation and records</em></summary><div className={styles.metricBreakdown}><b>How it is calculated</b><p>{formula}</p><b>Underlying sample evidence</b><p>{records}</p></div></details>)}
    </section>
    <section className={styles.exploreSection} aria-label="Explore dashboard sections">
      <div className={styles.sectionHead}><div><p className={styles.eyebrow}>EXPLORE PROFITPILOT</p><h2>Go deeper into your business</h2><p className={styles.muted}>Open a section to inspect the sample records, calculations and recommended next steps.</p></div></div>
      <div className={styles.exploreGrid}>
        <a href="#profit" className={styles.exploreCard}><span>01 · FINANCIALS</span><strong>Profit analytics <b>↗</b></strong><small>Order contribution, margin bridge, COGS and cost breakdown.</small></a>
        <a href="#marketing" className={styles.exploreCard}><span>02 · ACQUISITION</span><strong>Marketing performance <b>↗</b></strong><small>Channel spend, campaign ROAS, CAC and budget signals.</small></a>
        <a href="#attribution" className={styles.exploreCard}><span>03 · JOURNEYS</span><strong>Attribution <b>↗</b></strong><small>Compare first-touch, last-touch and position-based credit.</small></a>
        <a href="#inventory" className={styles.exploreCard}><span>04 · STOCK</span><strong>Inventory intelligence <b>↗</b></strong><small>Inventory value, stock cover and reorder warnings.</small></a>
        <a href="#customers" className={styles.exploreCard}><span>05 · RETENTION</span><strong>Customer profitability <b>↗</b></strong><small>Repeat rate, customer value, blended CAC and LTV:CAC.</small></a>
        <a href="#operations" className={styles.exploreCard}><span>06 · OPERATIONS</span><strong>Financial operations <b>↗</b></strong><small>Reconciliation, returns, suppliers, disputes and delivery.</small></a>
        <a href="#automation" className={styles.exploreCard}><span>07 · AI ASSISTANT</span><strong>Alerts and actions <b>↗</b></strong><small>Understand risks and inspect approval-first recommendations.</small></a>
      </div>
    </section>
    <section className={styles.chartGrid}>
      <article className={styles.panel}><div className={styles.sectionHead}><div><p className={styles.eyebrow}>DAILY TREND</p><h2>Sales and marketing spend</h2></div><span className={styles.muted}>Last 7 days · indexed</span></div><div className={styles.trendChart}>{trend.map(d=><div className={styles.trendColumn} key={d.day}><div className={styles.trendBars}><i style={{height:d.sales+"%"}}/><b style={{height:d.spend+"%"}}/></div><small>{d.day}</small></div>)}</div><div className={styles.legend}><span><i/>Sales</span><span><i/>Ad spend</span></div></article>
      <article className={styles.panel}><p className={styles.eyebrow}>PROFIT BRIDGE</p><h2>Where $84,290 goes</h2><div className={styles.bridgeRow}><span>Net sales</span><b>$84,290</b></div><div className={styles.bridgeTrack}><i style={{width:"100%"}}/></div><div className={styles.bridgeRow}><span>Product costs</span><b>−$29,480</b></div><div className={styles.bridgeTrack}><i className={styles.costBar} style={{width:"35%"}}/></div><div className={styles.bridgeRow}><span>Marketing</span><b>−$18,420</b></div><div className={styles.bridgeTrack}><i className={styles.spendBar} style={{width:"22%"}}/></div><div className={styles.bridgeRow}><span>Shipping, fees & refunds</span><b>−$10,220</b></div><div className={styles.bridgeTrack}><i className={styles.otherBar} style={{width:"12%"}}/></div><div className={styles.bridgeTotal}><span>Contribution profit</span><strong>$26,170</strong></div><p className={styles.muted}>Illustrative allocation. Some overhead and tax categories are not included.</p></article>
    </section>
    <section id="profit" className={styles.sectionBlock}><div className={styles.sectionHead}><div><p className={styles.eyebrow}>UNIT ECONOMICS</p><h2>Profit and order economics</h2><p className={styles.muted}>Understand the costs behind each sale, not just top-line revenue.</p></div></div><div className={styles.metrics+" "+styles.threeMetrics}>{[["Average order value","$67.65"],["Product gross margin","65.0%"],["Contribution per order","$21.00"]].map(([l,v])=><article className={styles.metric} key={l}><span>{l}</span><strong>{v}</strong></article>)}</div><div className={styles.tableWrap}><table className={styles.dataTable}><thead><tr><th>Order</th><th>Customer</th><th>Sales</th><th>COGS</th><th>Shipping</th><th>Contribution</th><th>Status</th></tr></thead><tbody>{orders.map(o=><tr key={o.id}><td>{o.id}</td><td>{o.customer}</td><td>{o.total}</td><td>{o.cogs}</td><td>{o.shipping}</td><td className={styles.positive}>{o.contribution}</td><td><span className={o.status==="Review"?styles.statusWarn:styles.statusGood}>{o.status}</span></td></tr>)}</tbody></table></div></section>
    <section id="marketing" className={styles.sectionBlock}><div className={styles.sectionHead}><div><p className={styles.eyebrow}>PAID MEDIA</p><h2>Marketing performance</h2><p className={styles.muted}>Channel-level spend and attributed sales. Attribution is not the same as incremental revenue.</p></div></div><div className={styles.tableWrap}><table className={styles.dataTable}><thead><tr><th>Channel</th><th>Spend</th><th>Attributed sales</th><th>ROAS</th><th>Blended CAC</th><th>Spend share</th></tr></thead><tbody>{channels.map(c=><tr key={c.name}><td>{c.name}</td><td>{c.spend}</td><td>{c.sales}</td><td>{c.roas}</td><td>{c.cac}</td><td><div className={styles.miniTrack}><i style={{width:c.share+"%"}}/></div>{c.share}%</td></tr>)}</tbody></table></div><h3 className={styles.subheading}>Campaign breakdown</h3><div className={styles.tableWrap}><table className={styles.dataTable}><thead><tr><th>Campaign</th><th>Channel</th><th>Spend</th><th>Attributed revenue</th><th>ROAS</th><th>Signal</th></tr></thead><tbody>{campaigns.map(c=><tr key={c.name}><td>{c.name}</td><td>{c.channel}</td><td>{c.spend}</td><td>{c.revenue}</td><td>{c.roas}</td><td><span className={styles.statusGood}>{c.status}</span></td></tr>)}</tbody></table></div></section>
    <section id="attribution" className={styles.sectionBlock}><div className={styles.sectionHead}><div><p className={styles.eyebrow}>CUSTOMER JOURNEYS</p><h2>Attribution comparison</h2><p className={styles.muted}>Illustrative order-credit allocation across touchpoints.</p></div></div><div className={styles.metrics+" "+styles.threeMetrics}>{[["First touch","$78,420"],["Last touch","$84,290"],["Position based","$81,760"]].map(([l,v])=><article className={styles.metric} key={l}><span>{l} attributed revenue</span><strong>{v}</strong></article>)}</div><div className={styles.panel}><h3>Example customer journey</h3><div className={styles.journey}><span>Paid social discovery</span><i>→</i><span>Google search</span><i>→</i><span>Direct visit</span><i>→</i><strong>Purchase $148</strong></div><p className={styles.muted}>Demo touchpoints are fictional. Real attribution requires consented pixel events, valid order matching and adequate coverage.</p></div></section>
    <section id="inventory" className={styles.sectionBlock}><div className={styles.sectionHead}><div><p className={styles.eyebrow}>WORKING CAPITAL</p><h2>Inventory cash intelligence</h2><p className={styles.muted}>Stock cover, inventory value and reorder signals.</p></div></div><div className={styles.metrics+" "+styles.threeMetrics}>{[["Inventory cost value","$42,680"],["Units on hand","1,842"],["SKUs below reorder point","7"]].map(([l,v])=><article className={styles.metric} key={l}><span>{l}</span><strong>{v}</strong></article>)}</div><div className={styles.tableWrap}><table className={styles.dataTable}><thead><tr><th>SKU</th><th>Product</th><th>On hand</th><th>Stock cover</th><th>Inventory cost</th><th>Recommendation</th></tr></thead><tbody>{products.map(p=><tr key={p.sku}><td>{p.sku}</td><td>{p.name}</td><td>{p.stock}</td><td>{p.days} days</td><td>{p.cost}</td><td><span className={p.status==="Healthy"?styles.statusGood:styles.statusWarn}>{p.status}</span></td></tr>)}</tbody></table></div></section>
    <section id="customers" className={styles.sectionBlock}><div className={styles.sectionHead}><div><p className={styles.eyebrow}>CUSTOMER VALUE</p><h2>Customer profitability</h2><p className={styles.muted}>Illustrative acquisition and repeat-purchase signals.</p></div></div><div className={styles.metrics+" "+styles.threeMetrics}>{[["First-time customers","752"],["Repeat purchase rate","28.6%"],["Blended CAC","$24.49"],["Revenue per customer","$112.08"],["Estimated 90-day LTV","$146.20"],["LTV : CAC","5.97x"]].map(([l,v])=><article className={styles.metric} key={l}><span>{l}</span><strong>{v}</strong></article>)}</div></section>
    <section id="operations" className={styles.sectionBlock}><div className={styles.sectionHead}><div><p className={styles.eyebrow}>BACK-OFFICE CONTROL</p><h2>Operations and financial health</h2></div></div><div className={styles.opsGrid}>{[["Financial reconciliation","94% matched","12 transactions need review"],["Returns intelligence","4.2% return rate","Top reason: sizing / fit"],["Supplier reliability","92% on-time","2 open supplier issues"],["Chargeback exposure","0.38% of orders","3 cases need evidence review"],["Fulfillment profitability","$8.40 avg. ship cost","18 shipments have exceptions"],["Cash-flow outlook","$18,600 projected","Illustrative 30-day net movement"]].map(([t,v,n])=><article className={styles.panel} key={t}><p className={styles.eyebrow}>OPERATIONS</p><h3>{t}</h3><strong className={styles.opsValue}>{v}</strong><p className={styles.muted}>{n}</p></article>)}</div></section>
    <section id="automation" className={styles.sectionBlock}><div className={styles.sectionHead}><div><p className={styles.eyebrow}>AI GROWTH ASSISTANT</p><h2>Alerts and recommended actions</h2><p className={styles.muted}>Suggestions are previews only. No action is executed in this demo.</p></div></div><div className={styles.alertList}>{alerts.map(a=><article className={styles.alertCard} key={a.title}><span className={a.level==="good"?styles.statusGood:styles.statusWarn}>{a.level==="good"?"Opportunity":"Needs attention"}</span><div><h3>{a.title}</h3><p>{a.detail}</p></div><button type="button" disabled>Review action</button></article>)}</div><div className={styles.panel+" "+styles.automationPanel}><div><p className={styles.eyebrow}>AUTOMATE PLAN</p><h3>Approval-first automation queue</h3><p className={styles.muted}>Preview a controlled workflow: recommendation → human approval → execution → audit log.</p></div><div className={styles.queueItem}><span>1</span><div><b>Reorder Travel Bottle 750ml</b><small>Suggested quantity: 120 · Awaiting approval</small></div><span className={styles.statusWarn}>Pending</span></div><div className={styles.queueItem}><span>2</span><div><b>Flag low-contribution orders</b><small>3 sample orders · Review margin drivers</small></div><span className={styles.statusWarn}>Pending</span></div></div></section>

    <section id="products" className={styles.sectionBlock}>
      <div className={styles.sectionHead}><div><p className={styles.eyebrow}>PRODUCT-LEVEL ECONOMICS</p><h2>Product profitability breakdown</h2><p className={styles.muted}>Sample SKU sales, unit economics, returns and contribution after variable costs.</p></div></div>
      <div className={styles.tableWrap}><table className={styles.dataTable}><thead><tr><th>Product / SKU</th><th>Units sold</th><th>Net sales</th><th>COGS</th><th>Gross profit</th><th>Return rate</th><th>Contribution</th><th>Margin</th></tr></thead><tbody>
        <tr><td>Everyday Carry Pack · CORE-001</td><td>428</td><td>$28,240</td><td>$9,630</td><td>$18,610</td><td>2.8%</td><td>$11,240</td><td className={styles.positive}>39.8%</td></tr>
        <tr><td>Travel Bottle 750ml · CORE-014</td><td>316</td><td>$18,960</td><td>$5,680</td><td>$13,280</td><td>6.3%</td><td>$7,140</td><td className={styles.positive}>37.7%</td></tr>
        <tr><td>Organizer Set · CORE-022</td><td>284</td><td>$17,040</td><td>$6,820</td><td>$10,220</td><td>5.6%</td><td>$4,760</td><td>27.9%</td></tr>
        <tr><td>Compact Sling · CORE-031</td><td>218</td><td>$20,050</td><td>$7,350</td><td>$12,700</td><td>2.1%</td><td>$3,030</td><td>15.1%</td></tr>
      </tbody></table></div>
      <p className={styles.muted}>Contribution includes illustrative allocated marketing, shipping and payment costs. Product-level allocations are examples, not audited accounting.</p>
    </section>
    <section id="expenses" className={styles.sectionBlock}>
      <div className={styles.sectionHead}><div><p className={styles.eyebrow}>COST CONTROL</p><h2>Detailed expense breakdown</h2><p className={styles.muted}>See which variable cost categories consume sales and where the sample period's spend is concentrated.</p></div></div>
      <div className={styles.metrics+" "+styles.threeMetrics}>
        {[["Total variable costs","$58,120"],["Variable cost ratio","68.9%"],["Unallocated overhead","Not included"]].map(([l,v])=><article className={styles.metric} key={l}><span>{l}</span><strong>{v}</strong></article>)}
      </div>
      <div className={styles.tableWrap}><table className={styles.dataTable}><thead><tr><th>Cost category</th><th>Amount</th><th>% of net sales</th><th>Basis</th><th>Data confidence</th></tr></thead><tbody>
        <tr><td>Product COGS</td><td>$29,480</td><td>35.0%</td><td>Unit cost × units sold</td><td><span className={styles.statusGood}>Sample input</span></td></tr>
        <tr><td>Paid marketing</td><td>$18,420</td><td>21.8%</td><td>Imported channel spend</td><td><span className={styles.statusGood}>Sample input</span></td></tr>
        <tr><td>Shipping and fulfillment</td><td>$5,460</td><td>6.5%</td><td>Label and fulfillment cost</td><td><span className={styles.statusWarn}>Estimated</span></td></tr>
        <tr><td>Payment processing</td><td>$2,840</td><td>3.4%</td><td>Blended fee assumption</td><td><span className={styles.statusWarn}>Estimated</span></td></tr>
        <tr><td>Refunds and discounts</td><td>$1,920</td><td>2.3%</td><td>Recorded sample adjustments</td><td><span className={styles.statusGood}>Sample input</span></td></tr>
      </tbody></table></div>
    </section>
    <section className={styles.sectionBlock}>
      <div className={styles.sectionHead}><div><p className={styles.eyebrow}>SALES QUALITY</p><h2>Sales channel and order mix</h2><p className={styles.muted}>A deeper view of how orders, discounts and customer types shape revenue quality.</p></div></div>
      <div className={styles.opsGrid}>
        <article className={styles.panel}><p className={styles.eyebrow}>ORDER MIX</p><h3>New vs returning</h3><strong className={styles.opsValue}>752 / 494</strong><p className={styles.muted}>60.4% first-time orders · 39.6% returning-customer orders.</p></article>
        <article className={styles.panel}><p className={styles.eyebrow}>DISCOUNTS</p><h3>Discounted sales</h3><strong className={styles.opsValue}>$7,860</strong><p className={styles.muted}>9.3% of gross sales · sample average discount 8.1%.</p></article>
        <article className={styles.panel}><p className={styles.eyebrow}>REFUNDS</p><h3>Refunded order value</h3><strong className={styles.opsValue}>$3,540</strong><p className={styles.muted}>4.2% sample refund rate · monitor SKU and reason patterns.</p></article>
      </div>
      <div className={styles.tableWrap}><table className={styles.dataTable}><thead><tr><th>Order segment</th><th>Orders</th><th>Net sales</th><th>AOV</th><th>Contribution / order</th><th>Share of sales</th></tr></thead><tbody>
        <tr><td>First-time customers</td><td>752</td><td>$48,610</td><td>$64.64</td><td>$18.20</td><td>57.7%</td></tr>
        <tr><td>Returning customers</td><td>494</td><td>$35,680</td><td>$72.23</td><td>$25.26</td><td>42.3%</td></tr>
      </tbody></table></div>
    </section>
    
    <section id="differentiators" className={styles.sectionBlock}>
      <div className={styles.sectionHead}><div><p className={styles.eyebrow}>PROFITPILOT SIGNATURE INTELLIGENCE</p><h2>Find, protect and grow real profit</h2><p className={styles.muted}>New decision tools designed to move beyond reporting. All figures below are fictional examples for this demo.</p></div><span className={styles.liveBadge}>10 intelligence tools</span></div>

      <div className={styles.opsGrid}>
        <article className={styles.panel}>
          <p className={styles.eyebrow}>01 · PROFIT LEAK DETECTOR</p><h3>Where profit may be leaking</h3><strong className={styles.opsValue}>$4,860</strong><p className={styles.muted}>Illustrative opportunity pool — not verified savings.</p>
          <div className={styles.bridgeRow}><span>High shipping cost</span><b>$1,420</b></div><div className={styles.bridgeRow}><span>Discount overuse</span><b>$1,180</b></div><div className={styles.bridgeRow}><span>Low-margin orders</span><b>$1,060</b></div><div className={styles.bridgeRow}><span>Refund patterns</span><b>$720</b></div><div className={styles.bridgeRow}><span>Processing fees</span><b>$480</b></div>
          <p className={styles.muted}>Next step: inspect affected orders and validate each cost before acting.</p>
        </article>
        <article className={styles.panel}>
          <p className={styles.eyebrow}>02 · PRICING & DISCOUNT SIMULATOR</p><h3>Price sensitivity scenarios</h3><div className={styles.tableWrap}><table className={styles.dataTable}><thead><tr><th>Scenario</th><th>Price change</th><th>Units assumption</th><th>Profit impact</th></tr></thead><tbody><tr><td>Current</td><td>0%</td><td>100%</td><td>$0</td></tr><tr><td>Small increase</td><td>+5%</td><td>−3%</td><td className={styles.positive}>+$1,940</td></tr><tr><td>Promotion</td><td>−10%</td><td>+12%</td><td>−$860</td></tr></tbody></table></div><p className={styles.muted}>Illustrative assumptions only. A live simulator must use product-level costs, elasticity and conversion history.</p>
        </article>
        <article className={styles.panel}>
          <p className={styles.eyebrow}>03 · CASH RECOVERY TRACKER</p><h3>Money to investigate</h3><strong className={styles.opsValue}>$2,740</strong><p className={styles.muted}>Illustrative unresolved balance across sample records.</p>
          <div className={styles.bridgeRow}><span>Processor settlement variance</span><b>$1,280</b></div><div className={styles.bridgeRow}><span>Courier adjustment</span><b>$860</b></div><div className={styles.bridgeRow}><span>Supplier credit due</span><b>$600</b></div><p className={styles.muted}>Track evidence, owner, due date and confirmed receipt. Do not count disputed amounts as recovered cash.</p>
        </article>
        <article className={styles.panel}>
          <p className={styles.eyebrow}>04 · PRODUCT PROFITABILITY RANKING</p><h3>SKU decisions</h3><div className={styles.tableWrap}><table className={styles.dataTable}><thead><tr><th>SKU</th><th>Contribution margin</th><th>Return rate</th><th>Signal</th></tr></thead><tbody><tr><td>CORE-001</td><td>39.8%</td><td>2.8%</td><td><span className={styles.statusGood}>Scale candidate</span></td></tr><tr><td>CORE-014</td><td>37.7%</td><td>6.3%</td><td><span className={styles.statusWarn}>Review returns</span></td></tr><tr><td>CORE-022</td><td>27.9%</td><td>5.6%</td><td><span className={styles.statusWarn}>Improve margin</span></td></tr><tr><td>CORE-031</td><td>15.1%</td><td>2.1%</td><td><span className={styles.statusWarn}>Review ad cost</span></td></tr></tbody></table></div>
        </article>
        <article className={styles.panel}>
          <p className={styles.eyebrow}>05 · SUPPLIER NEGOTIATION INTELLIGENCE</p><h3>Supplier scorecard</h3><strong className={styles.opsValue}>92% on-time</strong><p className={styles.muted}>Sample supplier reliability score.</p><div className={styles.bridgeRow}><span>Late deliveries</span><b>4</b></div><div className={styles.bridgeRow}><span>Short shipments</span><b>2</b></div><div className={styles.bridgeRow}><span>Cost increases flagged</span><b>3</b></div><p className={styles.muted}>Generate a negotiation brief from documented incidents, purchase orders and cost history.</p>
        </article>
        <article className={styles.panel}>
          <p className={styles.eyebrow}>06 · BUSINESS WHAT-IF SIMULATOR</p><h3>Stress-test a decision</h3><div className={styles.tableWrap}><table className={styles.dataTable}><thead><tr><th>Scenario</th><th>Assumption</th><th>Projected contribution</th></tr></thead><tbody><tr><td>Baseline</td><td>Current run-rate</td><td>$26,170</td></tr><tr><td>Ad spend increase</td><td>Spend +20%, same efficiency</td><td>$22,486</td></tr><tr><td>Shipping increase</td><td>Shipping +10%</td><td>$25,624</td></tr><tr><td>Conversion lift</td><td>Orders +5%, same mix</td><td>$27,479</td></tr></tbody></table></div><p className={styles.muted}>Directional scenario estimates; not forecasts or causal promises.</p>
        </article>
        <article className={styles.panel}>
          <p className={styles.eyebrow}>07 · CUSTOMER RISK & RETURNS</p><h3>Patterns requiring review</h3><strong className={styles.opsValue}>3 patterns</strong><p className={styles.muted}>Illustrative review queue.</p><div className={styles.bridgeRow}><span>Repeat return cluster</span><b>12 orders</b></div><div className={styles.bridgeRow}><span>Refund after delivery</span><b>5 orders</b></div><div className={styles.bridgeRow}><span>Address / order anomaly</span><b>2 orders</b></div><p className={styles.muted}>Signals are prompts for human review, not proof of fraud or customer misconduct.</p>
        </article>
        <article className={styles.panel}>
          <p className={styles.eyebrow}>08 · PROFIT CONFIDENCE SCORE</p><h3>Data reliability</h3><strong className={styles.opsValue}>86 / 100</strong><p className={styles.muted}>Sample confidence score. A live score should be derived from actual data coverage and freshness.</p><div className={styles.bridgeRow}><span>Order and sales coverage</span><b>98%</b></div><div className={styles.bridgeRow}><span>Product cost coverage</span><b>91%</b></div><div className={styles.bridgeRow}><span>Reconciliation coverage</span><b>94%</b></div><div className={styles.bridgeRow}><span>Marketing sync freshness</span><b>78%</b></div>
        </article>
        <article className={styles.panel}>
          <p className={styles.eyebrow}>09 · PROFIT RECOVERY ACTION CENTER</p><h3>Track approved opportunities</h3><strong className={styles.opsValue}>$1,360</strong><p className={styles.muted}>Illustrative potential recovery in the action queue — not realized savings.</p><div className={styles.queueItem}><span>1</span><div><b>Review carrier surcharge</b><small>Potential $520 · Evidence check required</small></div><span className={styles.statusWarn}>Review</span></div><div className={styles.queueItem}><span>2</span><div><b>Resolve processor variance</b><small>Potential $840 · Reconcile settlement</small></div><span className={styles.statusWarn}>Review</span></div><p className={styles.muted}>Live actions require explicit merchant approval, idempotency controls and an audit trail.</p>
        </article>
        <article className={styles.panel}>
          <p className={styles.eyebrow}>10 · BUSINESS SURVIVAL SIMULATOR</p><h3>Operating runway stress test</h3><strong className={styles.opsValue}>4.2 months</strong><p className={styles.muted}>Illustrative runway under the demo's assumed cash balance and monthly net burn.</p><div className={styles.bridgeRow}><span>Base case</span><b>4.2 months</b></div><div className={styles.bridgeRow}><span>Sales decline 20%</span><b>3.1 months</b></div><div className={styles.bridgeRow}><span>Supplier delay 30 days</span><b>3.6 months</b></div><p className={styles.muted}>Requires a verified cash balance, committed obligations and a complete cash-flow model. This demo is not financial advice.</p>
        </article>
      </div>

    
    <section id="risk-opportunity" className={styles.sectionBlock}>
      <div className={styles.sectionHead}><div><p className={styles.eyebrow}>RISK & OPPORTUNITY ENGINE</p><h2>Find revenue friction and protect customer value</h2><p className={styles.muted}>Five additional decision modules. The records and signals below are fictional demo examples; live detection requires the relevant Shopify, review, support and search-visibility data sources.</p></div><span className={styles.liveBadge}>Demo preview</span></div>
      <div className={styles.opsGrid}>
        <article className={styles.panel}><p className={styles.eyebrow}>14 · FRAUD & ORDER RISK</p><h3>Review unusual order patterns</h3><strong className={styles.opsValue}>7 orders flagged</strong><p className={styles.muted}>Illustrative risk queue. A flag is a reason to inspect an order, not a fraud verdict.</p><div className={styles.bridgeRow}><span>Repeated high-value attempts</span><b>2</b></div><div className={styles.bridgeRow}><span>Address / billing mismatch</span><b>3</b></div><div className={styles.bridgeRow}><span>Repeat refund pattern</span><b>2</b></div><details className={styles.drilldown}><summary>Open review checklist</summary><ul><li>Inspect Shopify order and payment-provider signals.</li><li>Compare prior fulfilled orders and refund history.</li><li>Request manual review before cancellation or fulfillment holds.</li><li>Record the decision and evidence for an audit trail.</li></ul></details></article>
        <article className={styles.panel}><p className={styles.eyebrow}>15 · CONVERSION LOSS DETECTIVE</p><h3>Find where shoppers drop out</h3><strong className={styles.opsValue}>18.4% checkout completion</strong><p className={styles.muted}>Illustrative funnel. A live view must reconcile consented storefront events with Shopify checkout and order counts.</p><div className={styles.bridgeRow}><span>Product views</span><b>12,400</b></div><div className={styles.bridgeRow}><span>Add to cart</span><b>1,860 · 15.0%</b></div><div className={styles.bridgeRow}><span>Reached checkout</span><b>620 · 33.3%</b></div><div className={styles.bridgeRow}><span>Completed orders</span><b>382 · 61.6%</b></div><details className={styles.drilldown}><summary>Inspect likely friction points</summary><ul><li>Compare mobile and desktop funnel steps.</li><li>Check product-page speed, broken variants and stock availability.</li><li>Review shipping surprises, payment failures and discount-code errors.</li><li>Prioritize tests by estimated recoverable contribution, not sessions alone.</li></ul></details></article>
        <article className={styles.panel}><p className={styles.eyebrow}>16 · CUSTOMER CHURN PREVENTION</p><h3>Identify customers at risk of not returning</h3><strong className={styles.opsValue}>126 customers to re-engage</strong><p className={styles.muted}>Illustrative cohort. Do not treat inactivity as certain churn; segment by normal repurchase cycle and consent.</p><div className={styles.bridgeRow}><span>Past high-value customers</span><b>38</b></div><div className={styles.bridgeRow}><span>Repeat buyers past expected cycle</span><b>54</b></div><div className={styles.bridgeRow}><span>Recent complaint / refund cohort</span><b>34</b></div><details className={styles.drilldown}><summary>Retention playbook</summary><ul><li>Calculate expected reorder timing by product category.</li><li>Exclude unsubscribed customers and honor marketing preferences.</li><li>Choose a relevant service or replenishment message.</li><li>Measure incremental repeat contribution against a holdout group.</li></ul></details></article>
        <article className={styles.panel}><p className={styles.eyebrow}>17 · PRODUCT QUALITY INTELLIGENCE</p><h3>Connect complaints to product margin</h3><strong className={styles.opsValue}>2 SKUs need investigation</strong><p className={styles.muted}>Illustrative relationship between review themes, returns and contribution; correlation does not establish a product defect.</p><div className={styles.bridgeRow}><span>Travel Bottle · leakage mentions</span><b>11</b></div><div className={styles.bridgeRow}><span>Organizer Set · damaged-on-arrival</span><b>7</b></div><div className={styles.bridgeRow}><span>Returns linked to these themes</span><b>18</b></div><details className={styles.drilldown}><summary>Quality investigation steps</summary><ul><li>Group review and support-ticket themes by SKU and batch.</li><li>Compare return reasons, supplier lots and fulfillment damage.</li><li>Estimate refunds, replacement costs and contribution impact.</li><li>Confirm with supplier or quality evidence before changing a listing.</li></ul></details></article>
        <article className={styles.panel}><p className={styles.eyebrow}>18 · AI SEARCH VISIBILITY</p><h3>Track discovery beyond paid ads</h3><strong className={styles.opsValue}>Not connected</strong><p className={styles.muted}>A proposed measurement workspace, not a live ranking report. No search engines or AI answer engines are queried in this demo.</p><div className={styles.bridgeRow}><span>Brand query coverage</span><b>Awaiting source data</b></div><div className={styles.bridgeRow}><span>Product mention tracking</span><b>Awaiting source data</b></div><div className={styles.bridgeRow}><span>Referral / assisted orders</span><b>Awaiting attribution</b></div><details className={styles.drilldown}><summary>What a connected report should measure</summary><ul><li>Track a merchant-approved set of brand and product queries over time.</li><li>Record source, date, geography and citation/mention evidence.</li><li>Separate observed mentions from estimated visibility.</li><li>Connect measurable referral sessions and orders without claiming causality.</li></ul></details></article>
      </div>
    </section>

      <div className={styles.signatureGrid}>
        <article id="profit-protection" className={styles.signaturePanel}>
          <p className={styles.eyebrow}>11 · PROFIT PROTECTION SYSTEM</p><h3>Catch margin risks before they compound</h3>
          <p className={styles.muted}>Prioritized signals from illustrative dashboard records. Review evidence before acting.</p>
          <div className={styles.protectionRisk}><span className={styles.statusWarn}>High priority</span><div><b>Low-margin campaign spend</b><small>Compact Sling shows 15.1% contribution margin. Check campaign cost allocation before scaling.</small></div><strong>$3,030</strong></div>
          <div className={styles.protectionRisk}><span className={styles.statusWarn}>High priority</span><div><b>Return-rate pressure</b><small>Travel Bottle return rate is 6.3%. Compare reason codes, supplier batches and fulfillment damage.</small></div><strong>6.3%</strong></div>
          <div className={styles.protectionRisk}><span className={styles.statusGood}>Monitor</span><div><b>Shipping cost drift</b><small>Review carrier surcharges and shipment exceptions against expected label costs.</small></div><strong>$1,420</strong></div>
          <details className={styles.drilldown}><summary>Open protection playbook</summary><ol><li>Confirm affected orders and date range.</li><li>Compare Shopify orders, ad spend, refunds and shipment records.</li><li>Assign an owner and evidence link.</li><li>Approve any price, budget or fulfillment change separately.</li></ol><p className={styles.muted}>No campaigns, prices or orders are changed in this demo.</p></details>
        </article>
        <article id="digital-twin" className={styles.signaturePanel}>
          <p className={styles.eyebrow}>12 · ECOMMERCE BUSINESS DIGITAL TWIN</p><h3>Model the impact of a business decision</h3>
          <p className={styles.muted}>Compare illustrative scenarios against the demo baseline. Outputs are directional arithmetic, not forecasts.</p>
          <div className={styles.twinBaseline}><span>Baseline contribution</span><strong>$26,170</strong><small>30-day sample · before unrecorded overhead and tax</small></div>
          <div className={styles.tableWrap}><table className={styles.dataTable}><thead><tr><th>Scenario</th><th>Assumption</th><th>Contribution</th><th>Change</th></tr></thead><tbody>
            <tr><td>Baseline</td><td>Current sample run-rate</td><td>$26,170</td><td>—</td></tr>
            <tr><td>Ad pressure</td><td>Marketing +20%</td><td>$22,486</td><td>−$3,684</td></tr>
            <tr><td>Supplier increase</td><td>COGS +8%</td><td>$23,812</td><td>−$2,358</td></tr>
            <tr><td>Conversion lift</td><td>Orders +5%, same mix</td><td>$27,479</td><td>+$1,309</td></tr>
          </tbody></table></div>
          <details className={styles.drilldown}><summary>See model inputs and limitations</summary><ul><li>Net sales: $84,290.</li><li>Product costs: $29,480.</li><li>Marketing: $18,420.</li><li>Other variable costs: $10,220.</li><li>Real use needs historical elasticity, capacity, cash timing and validated cost data.</li></ul></details>
        </article>
        <article id="exit-readiness" className={styles.signaturePanel}>
          <p className={styles.eyebrow}>13 · EXIT READINESS & VALUATION CENTER</p><h3>Prepare a buyer-ready evidence room</h3>
          <p className={styles.muted}>A diligence checklist, not a valuation opinion. No verified ARR, bank statements, tax returns or customer contracts are present in this demo.</p>
          <div className={styles.exitMetrics}><div><span>Revenue quality</span><b>Needs verification</b></div><div><span>Profit consistency</span><b>Needs 12-month history</b></div><div><span>Customer concentration</span><b>Not assessed</b></div><div><span>Financial records</span><b>Not connected</b></div></div>
          <details className={styles.drilldown}><summary>Buyer diligence checklist</summary><ul><li>12–24 months of monthly P&amp;L and bank/processor reconciliations.</li><li>ARR/MRR bridge, churn, refunds and customer cohort retention.</li><li>Customer concentration, contract terms and renewal evidence.</li><li>IP ownership, repository access controls and contractor assignments.</li><li>Tax filings, liabilities, inventory obligations and supplier contracts.</li><li>Source data for every headline metric.</li></ul></details>
          <p className={styles.muted}>Any valuation scenario must use verified recurring revenue, growth, margins, churn, concentration and deal structure. No sale price is implied.</p>
        </article>
      </div>
    </section>

    <section id="gemini-ai" className={styles.sectionBlock}>
      <div className={styles.sectionHead}><div><p className={styles.eyebrow}>LIVE AI FEATURE TEST</p><h2>ProfitPilot AI Business Analyst</h2><p className={styles.muted}>Ask questions and get business insights from ProfitPilot AI, powered by Google Gemini, using this demo's fictional store data.</p></div><span className={styles.liveBadge}>{data.geminiConfigured ? "API key detected" : "API key missing"}</span></div>
      <div className={styles.panel}>
        <div className={styles.warning}>DEMO DATA ONLY · No Shopify store or ad account is connected. All figures are fictional examples.</div>
        <Form method="post" style={{ display: "grid", gap: 12, marginTop: 18 }}>
          <input type="hidden" name="intent" value="gemini"/>
          <label htmlFor="demo-gemini-question">Ask ProfitPilot AI about this sample business</label>
          <textarea id="demo-gemini-question" name="question" rows={4} maxLength={500} required defaultValue="Why is contribution profit only 31.1% of sales, and what three actions should I prioritize to improve it?" placeholder="Ask about profit, campaigns, inventory or customer retention..." style={{ width: "100%", boxSizing: "border-box", padding: 14, border: "1px solid #cbd5e1", borderRadius: 10, font: "inherit" }}/>
          <button type="submit" style={{ justifySelf: "start", border: 0, borderRadius: 9, padding: "12px 18px", background: "#17365f", color: "#fff", fontWeight: 700 }}>Ask ProfitPilot AI →</button>
        </Form>
        {actionData && "geminiError" in actionData ? <p className={styles.error} role="alert">{actionData.geminiError}</p> : null}
        {actionData && "geminiAnswer" in actionData ? <div style={{ marginTop: 20, whiteSpace: "pre-wrap", lineHeight: 1.8 }}><p className={styles.eyebrow}>LIVE PROFITPILOT AI RESPONSE · {actionData.geminiModel}</p><p><strong>✓ ProfitPilot AI responded successfully</strong></p>{actionData.geminiAnswer}</div> : null}
      </div>
    </section>
    <footer className={styles.footer}>ProfitPilot demo workspace · Sample data only · No live systems are accessed or modified.</footer>
  </main>;
}
