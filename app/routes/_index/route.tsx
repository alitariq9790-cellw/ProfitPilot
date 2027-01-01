import type { LoaderFunctionArgs, MetaFunction } from "react-router";
import { redirect } from "react-router";
import styles from "./styles.module.css";

export const meta: MetaFunction = () => [
  { title: "Vexomera — Ecommerce Profit & Marketing Analytics" },
  { name: "description", content: "See Shopify revenue, costs, marketing performance and customer profitability in one workspace. Make better-informed ecommerce growth decisions." },
];

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const url = new URL(request.url);
  if (url.searchParams.get("shop")) throw redirect(`/app?${url.searchParams.toString()}`);
  return null;
};

const capabilities = [
  { number: "01", label: "PROFIT CLARITY", title: "Know what you actually keep.", body: "Bring sales, refunds, product costs, shipping and expenses into a clearer view of store performance.", href: "/app", link: "Explore profit dashboard", icon: "↗" },
  { number: "02", label: "MEASUREMENT", title: "Look beyond platform ROAS.", body: "Inspect attribution journeys, compare marketing performance and understand the limits of each measurement method.", href: "/app/attribution", link: "Explore attribution", icon: "◎" },
  { number: "03", label: "GROWTH INTELLIGENCE", title: "Find the next useful action.", body: "Investigate campaign efficiency, customer value, creative trends and opportunities to improve contribution.", href: "/app/marketing", link: "Explore marketing analytics", icon: "✦" },
];

export default function Home() {
  return <main className={styles.site}>
    <header className={styles.header}>
      <a className={styles.brand} href="/" aria-label="Vexomera home"><img src="/vexomera-logo.svg" alt="Vexomera" style={{ width: 166, height: 38, objectFit: "contain" }} /></a>
      <nav className={styles.nav} aria-label="Main navigation"><a href="#platform">Platform</a><a href="#measurement">Measurement</a><a href="#workflow">How it works</a><a href="#faq">FAQ</a><a href="/billing">Pricing</a></nav>
      <div className={styles.headerActions}><a className={styles.signIn} href="/account/login">Account sign in</a><a className={styles.signIn} href="/account/signup">Sign up</a><a className={styles.signIn} href="/demo">Try demo</a><a className={styles.headerCta} href="/account/signup">Get started <span>↗</span></a></div>
    </header>

    <section className={styles.hero}>
      <div className={styles.heroCopy}>
        <div className={styles.eyebrow}><i/> THE PROFIT WORKSPACE FOR ECOMMERCE</div>
        <h1>Grow your store.<br/><span>Keep more profit.</span></h1>
        <p className={styles.heroText}>Bring Shopify sales, costs and marketing performance into one workspace—so you can make growth decisions with a clearer view of what your business earns.</p>
        <div className={styles.heroActions}><a className={styles.primaryCta} href="/account/signup">Create your account <span>→</span></a><a className={styles.textCta} href="/demo">Explore demo ↗</a><a className={styles.textCta} href="/billing">View plans ↗</a></div>
        <div className={styles.proofLine}><span>✓</span> Shopify-first analytics <b>·</b> Historical CSV import <b>·</b> Clearly labelled demo data</div>
      </div>
      <div className={styles.dashboardWrap}>
        <div className={styles.dashboard}>
          <div className={styles.dashTop}><div className={styles.dashBrand}><span className={styles.miniMark}>P</span><div><b>Business overview</b><small>STORE PERFORMANCE</small></div></div><span className={styles.demoTag}>WORKSPACE PREVIEW</span></div>
          <div className={styles.dashPeriod}>Illustrative 30-day snapshot <span>⌄</span></div>
          <div className={styles.metricGrid}><div className={styles.metric}><small>Net sales</small><b>$84,290</b><span>Illustrative</span></div><div className={styles.metric}><small>Ad spend</small><b>$18,420</b><span>Illustrative</span></div><div className={styles.metric}><small>Contribution</small><b>$26,170</b><span>Cost coverage matters</span></div></div>
          <div className={styles.chartCard}><div className={styles.chartTitle}><div><b>Revenue & marketing spend</b><small>Illustrative trend · not live data</small></div><span className={styles.legend}><i/> Revenue <i/> Spend</span></div>
            <div className={styles.chartArea}><div className={styles.chartGrid}><i/><i/><i/><i/></div><svg viewBox="0 0 600 175" preserveAspectRatio="none" role="img" aria-label="Illustrative revenue and advertising spend trend"><defs><linearGradient id="profitArea" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor="#2563a6" stopOpacity=".22"/><stop offset="1" stopColor="#2563a6" stopOpacity="0"/></linearGradient></defs><path d="M0 135 C45 130 55 112 95 119 S150 91 190 103 S245 70 285 82 S340 54 380 65 S435 37 475 48 S535 18 600 24 L600 175 L0 175Z" fill="url(#profitArea)"/><path d="M0 135 C45 130 55 112 95 119 S150 91 190 103 S245 70 285 82 S340 54 380 65 S435 37 475 48 S535 18 600 24" fill="none" stroke="#2563a6" strokeWidth="3"/><path d="M0 154 C55 148 80 140 125 145 S190 128 235 137 S300 118 350 126 S420 107 465 117 S540 95 600 103" fill="none" stroke="#24a47d" strokeWidth="2.5" strokeDasharray="5 5"/></svg><div className={styles.chartLabels}><span>Wk 1</span><span>Wk 2</span><span>Wk 3</span><span>Wk 4</span></div></div>
          </div>
          <div className={styles.insight}><span className={styles.insightIcon}>✦</span><div><small>DECISION SUPPORT</small><b>Understand margin before scaling spend</b><p>Review product costs, refunds and marketing spend together.</p></div></div>
        </div>
        <div className={styles.floatingNote}><span>✓</span><div><b>One clearer picture</b><small>Sales · costs · marketing</small></div></div>
      </div>
    </section>

    <section className={styles.trustStrip}><span>ONE WORKSPACE FOR THE METRICS THAT MATTER</span><div><b>REVENUE</b><i/><b>PRODUCT COSTS</b><i/><b>AD SPEND</b><i/><b>CUSTOMERS</b><i/><b>OPERATIONS</b></div></section>

    <section className={styles.platform} id="platform"><div className={styles.sectionHead}><div className={styles.eyebrow}>FROM REPORTING TO DECISIONS</div><h2>Stop stitching reports together.<br/><span>See the whole business.</span></h2><p>Vexomera is designed around the questions ecommerce operators ask every day: what made money, what drove it, and where should we look next?</p></div>
      <div className={styles.capabilityGrid}>{capabilities.map(item=><article className={styles.capability} key={item.number}><div className={styles.capTop}><span>{item.number} / {item.label}</span><b>{item.icon}</b></div><h3>{item.title}</h3><p>{item.body}</p><a href={item.href}>{item.link} ↗</a></article>)}</div>
    </section>

    <section className={styles.measurement} id="measurement"><div className={styles.measureCopy}><div className={styles.eyebrow}>MEASURE WITH CONTEXT</div><h2>Attribution is a lens.<br/><span>Profit is the outcome.</span></h2><p>Understand the difference between reported platform conversions, store-level performance and modeled estimates. Vexomera keeps the context visible instead of presenting every number as certainty.</p><ul><li><b>Multi-touch attribution</b><span>Explore first-touch, last-touch, linear and weighted journeys from available consented touchpoints.</span></li><li><b>Marketing mix modeling</b><span>Analyze historical revenue and channel spend with holdout diagnostics and readiness checks.</span></li><li><b>Geo experiments</b><span>Evaluate geographic experiments cautiously. Observational estimates are not proof of causation.</span></li></ul><a className={styles.inlineLink} href="/app/measurement">Explore measurement lab ↗</a></div>
      <div className={styles.measurePanel}><div className={styles.panelHeader}><div><small>MEASUREMENT WORKSPACE</small><b>Know what the data can say</b></div><span>TRANSPARENT BY DESIGN</span></div><div className={styles.methodRow}><strong>01</strong><div><b>Attribution</b><small>Observed customer touchpoints</small></div><em>Journey-based</em></div><div className={styles.methodRow}><strong>02</strong><div><b>MMM</b><small>Historical channel-level patterns</small></div><em>Model-based</em></div><div className={styles.methodRow}><strong>03</strong><div><b>Geo experiments</b><small>Treatment vs. comparison regions</small></div><em>Experiment-based</em></div><div className={styles.panelFoot}>ⓘ Data coverage, assumptions and validation determine how confidently results can guide decisions.</div></div>
    </section>

    <section className={styles.workflow} id="workflow"><div className={styles.sectionHead}><div className={styles.eyebrow}>GET STARTED IN THREE STEPS</div><h2>Your data. Your store.<br/><span>A clearer path forward.</span></h2></div><div className={styles.steps}><article><strong>01</strong><h3>Connect Shopify</h3><p>Authorize your store to bring in available orders and product data.</p></article><article><strong>02</strong><h3>Add marketing context</h3><p>Connect supported sources or import historical Shopify, Meta and Google CSV exports.</p></article><article><strong>03</strong><h3>Explore the numbers</h3><p>Review profitability, measurement diagnostics and growth opportunities with clear data limitations.</p></article></div>
      <div className={styles.importCallout}><div><b>Testing without a live store?</b><p>Use anonymized historical CSV exports from a consenting merchant. Imported measurement data stays separate from live profit reporting.</p></div><a href="/account/signup">Get started →</a></div>
    </section>

    <section className={styles.platform} id="workspace">
      <div className={styles.sectionHead}>
        <div className={styles.eyebrow}>THE VEXOMERA WORKSPACE</div>
        <h2>Every important number.<br/><span>One Shopify-first view.</span></h2>
        <p>Start with Shopify sales and costs, then add marketing and operational context. Each metric stays connected to its source and data coverage.</p>
      </div>
      <div className={styles.capabilityGrid}>
        <article className={styles.capability}><div className={styles.capTop}><span>01 / PROFIT BRIDGE</span><b>↗</b></div><h3>Trace revenue to contribution profit.</h3><p>Review net sales, product costs, refunds, shipping, payment fees and recorded expenses in one calculation.</p><a href="/app">Open profit dashboard ↗</a></article>
        <article className={styles.capability}><div className={styles.capTop}><span>02 / PRODUCTS & STOCK</span><b>◈</b></div><h3>Understand product and inventory economics.</h3><p>Explore SKU margins, cost coverage, stock exposure, supplier performance and reorder signals.</p><a href="/app/inventory">Open inventory intelligence ↗</a></article>
        <article className={styles.capability}><div className={styles.capTop}><span>03 / MARKETING</span><b>◎</b></div><h3>Measure campaigns against profit.</h3><p>Bring supported ad spend and creative metrics alongside Shopify outcomes, with provider-reported results clearly separated.</p><a href="/app/ads">Open ad analytics ↗</a></article>
        <article className={styles.capability}><div className={styles.capTop}><span>04 / MEASUREMENT</span><b>⌁</b></div><h3>Explore attribution and incrementality.</h3><p>Inspect customer journeys, historical channel patterns and experiment readiness without presenting estimates as certainty.</p><a href="/app/measurement">Open measurement lab ↗</a></article>
        <article className={styles.capability}><div className={styles.capTop}><span>05 / CASH & OPERATIONS</span><b>▤</b></div><h3>Follow money through operations.</h3><p>Review payouts, shipping costs, fulfillment, supplier events, returns and chargeback exposure.</p><a href="/app/operations-intelligence">Open operations intelligence ↗</a></article>
        <article className={styles.capability}><div className={styles.capTop}><span>06 / CUSTOMERS</span><b>◉</b></div><h3>See customer value over time.</h3><p>Explore cohorts, repeat purchase behavior, acquisition economics and customer profitability.</p><a href="/app/customers">Open customer intelligence ↗</a></article>
        <article className={styles.capability}><div className={styles.capTop}><span>07 / MULTI-STORE</span><b>▦</b></div><h3>Bring multiple Shopify stores together.</h3><p>Compare authorized stores and review consolidated performance with store-level separation.</p><a href="/app/multi-store">Open multi-store analytics ↗</a></article>
        <article className={styles.capability}><div className={styles.capTop}><span>08 / AI & REPORTING</span><b>✦</b></div><h3>Turn analysis into reviewed actions.</h3><p>Use AI insights, saved reports and approval-first automation to investigate opportunities before acting.</p><a href="/app/autopilot">Open AI operator ↗</a></article>
      </div>
    </section>
    <section className={styles.bottomCta}><div><div className={styles.eyebrow}>MAKE YOUR NEXT DECISION A BETTER ONE</div><h2>Build growth on a<br/><span>clearer view of profit.</span></h2><p>Connect your Shopify store and bring sales, costs and marketing performance into focus.</p></div><div className={styles.ctaCard}><span className={styles.ctaMark}>P</span><h3>Start with your store</h3><p>Open Vexomera and explore your commerce performance workspace.</p><a className={styles.primaryCta} href="/account/signup">Create account →</a><small>An active subscription is required before connecting Shopify.</small></div></section>

    <section className={styles.faq} id="faq"><div className={styles.eyebrow}>COMMON QUESTIONS</div><h2>Good to know before you start.</h2><div className={styles.faqGrid}><details><summary>Do I need a Shopify store?</summary><p>A connected Shopify store is required for live profit analytics. You can also explore clearly labelled demo data or import anonymized historical CSVs for historical measurement workflows.</p></details><details><summary>Can I test without paying?</summary><p>Use the labelled demo workspace to explore sample data. Live Shopify connections require an active, verified subscription.</p></details><details><summary>Does Vexomera guarantee accurate attribution?</summary><p>No attribution method can recover every missing signal. Results depend on consent, tracking coverage, data quality and methodology. Vexomera surfaces diagnostics and limitations to support interpretation.</p></details><details><summary>Can I use MMM and GeoLift immediately?</summary><p>MMM needs sufficient consistent historical revenue and channel-spend data. GeoLift needs a properly designed experiment and suitable geographic data; observational data alone does not establish causality.</p></details></div></section>

    <footer className={styles.footer}><a className={styles.brand} href="/"><img src="/vexomera-logo.svg" alt="Vexomera" style={{ width: 166, height: 38, objectFit: "contain" }} /></a><span>Commerce performance, with profit in focus.</span><div><a href="/account/signup">Sign in</a><a href="/billing">Pricing</a><a href="/demo">Demo</a><a href="#platform">Platform</a><a href="#faq">FAQ</a></div><small>© 2026 Vexomera</small></footer>
  </main>;
}
