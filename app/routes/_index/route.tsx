import type { LoaderFunctionArgs } from "react-router";
import { redirect } from "react-router";
import styles from "./styles.module.css";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const url = new URL(request.url);
  if (url.searchParams.get("shop")) {
    throw redirect(`/app?${url.searchParams.toString()}`);
  }
  return null;
};

const channels = ["Shopify", "TikTok Shop", "WooCommerce", "eBay"];

export default function App() {
  return (
    <main className={styles.site}>
      <header className={styles.header}>
        <a className={styles.brand} href="/" aria-label="Profit Dashboard home">
          <span className={styles.brandMark}>p</span>
          <span>profit<span className={styles.brandAccent}>pilot</span></span>
        </a>
        <nav className={styles.nav} aria-label="Main navigation">
          <a href="#platform">Platform</a>
          <a href="#measurement">Measurement</a>
          <a href="#intelligence">Intelligence</a>
          <a href="#integrations">Integrations</a>
        </nav>
        <div className={styles.headerActions}>
          <a className={styles.loginLink} href="/auth/login">Connect store</a>
          <a className={styles.headerCta} href="/auth/login">Connect Shopify <span>↗</span></a>
        </div>
      </header>

      <section className={styles.hero}>
        <div className={styles.heroGlow} />
        <div className={styles.heroCopy}>
          <div className={styles.eyebrow}><span className={styles.pulse} /> COMMERCE PERFORMANCE PLATFORM</div>
          <h1>Turn ad spend into <span>profitable growth.</span></h1>
          <p className={styles.heroText}>One clear view of your sales, marketing and margins. Understand what drives growth across every store and channel—and know what to do next.</p>
          <div className={styles.heroActions}>
            <a className={styles.primaryCta} href="/auth/login">Explore your dashboard <span>→</span></a>
            <a className={styles.secondaryCta} href="#platform">See how it works <span>↓</span></a>
          </div>
          <div className={styles.heroProof}><span className={styles.avatarStack}><i> S </i><i> T </i><i> W </i><i> e </i></span><span>One workspace. Multiple commerce channels.</span></div>
        </div>
        <div className={styles.heroVisual} aria-label="Illustrative commerce analytics dashboard preview">
          <div className={styles.visualTop}><div><span className={styles.liveDot} /> BUSINESS OVERVIEW</div><span className={styles.period}>Last 30 days⌄</span></div>
          <div className={styles.visualMetrics}>
            <div className={styles.metric}><small>Total revenue</small><strong>$284,920</strong><em>↗ 18.6%</em></div>
            <div className={styles.metric}><small>Blended ROAS</small><strong>4.82x</strong><em>↗ 12.4%</em></div>
            <div className={styles.metric}><small>Contribution margin</small><strong>32.8%</strong><em>↗ 4.1%</em></div>
          </div>
          <div className={styles.chartPanel}>
            <div className={styles.chartHeading}><div><b>Revenue & ad spend</b><small>Performance overview</small></div><span className={styles.chartLegend}><i /> Revenue <i /> Ad spend</span></div>
            <div className={styles.chart}>
              <div className={styles.chartLines}><i /><i /><i /><i /></div>
              <svg viewBox="0 0 620 170" role="img" aria-label="Illustrative rising revenue and advertising spend trend" preserveAspectRatio="none">
                <defs><linearGradient id="area" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor="#8b7cff" stopOpacity=".32"/><stop offset="1" stopColor="#8b7cff" stopOpacity="0"/></linearGradient></defs>
                <path d="M0 132 C35 128 40 105 72 112 S112 120 140 94 S185 106 210 81 S250 90 280 69 S325 78 350 52 S390 67 420 43 S460 57 490 31 S535 48 560 20 S590 30 620 10 L620 170 L0 170Z" fill="url(#area)"/>
                <path d="M0 132 C35 128 40 105 72 112 S112 120 140 94 S185 106 210 81 S250 90 280 69 S325 78 350 52 S390 67 420 43 S460 57 490 31 S535 48 560 20 S590 30 620 10" fill="none" stroke="#a89bff" strokeWidth="3"/>
                <path d="M0 150 C45 144 62 135 95 141 S145 132 180 137 S235 121 270 128 S325 110 360 119 S420 101 455 109 S510 92 550 101 S590 88 620 83" fill="none" stroke="#55d6b0" strokeWidth="2.5" strokeDasharray="5 5"/>
              </svg>
              <div className={styles.chartDates}><span>May 01</span><span>May 08</span><span>May 15</span><span>May 22</span><span>May 30</span></div>
            </div>
          </div>
          <div className={styles.visualBottom}>
            <div className={styles.channelCard}><small>TOP CHANNEL</small><b><span className={styles.channelIcon}>M</span> Meta Ads</b><strong>5.24x <em>ROAS</em></strong></div>
            <div className={styles.aiCard}><span className={styles.aiSpark}>✦</span><div><small>AI BUSINESS INSIGHT</small><b>Growth opportunity detected</b><p>Shift budget toward your highest-margin campaigns.</p></div><span className={styles.aiArrow}>↗</span></div>
          </div>
          <div className={styles.previewNote}>Illustrative dashboard preview · Sample figures</div>
        </div>
      </section>

      <section className={styles.channelStrip} id="integrations">
        <p>YOUR COMMERCE, CONNECTED</p>
        <div className={styles.channelNames}>{channels.map((channel) => <span key={channel}>{channel}</span>)}</div>
      </section>

      <section className={styles.featureSection} id="platform">
        <div className={styles.sectionIntro}>
          <div className={styles.eyebrow}>THE FULL PICTURE</div>
          <h2>Know what’s working.<br/><span>Know what to do next.</span></h2>
          <p>Bring commerce, advertising and customer data together in one decision-making workspace.</p>
        </div>
        <div className={styles.featureGrid} id="measurement">
          <article className={styles.featureCard}>
            <div className={styles.featureNumber}>01 / MEASURE</div><div className={styles.featureIcon}>◈</div>
            <h3>See the real drivers of growth.</h3><p>Unify store revenue, refunds, costs and ad performance. Compare channel results with consistent definitions and transparent data coverage.</p>
            <a href="/app/attribution">Explore measurement <span>↗</span></a>
            <div className={styles.miniBars}><i style={{height:"34%"}}/><i style={{height:"53%"}}/><i style={{height:"46%"}}/><i style={{height:"72%"}}/><i style={{height:"61%"}}/><i style={{height:"88%"}}/><i style={{height:"100%"}}/></div>
          </article>
          <article className={styles.featureCard}>
            <div className={styles.featureNumber}>02 / OPTIMIZE</div><div className={styles.featureIcon}>◎</div>
            <h3>Find your next best opportunity.</h3><p>Drill into campaigns, products and customer segments to spot wasted spend, rising acquisition costs and profitable growth pockets.</p>
            <a href="/app/marketing">Explore acquisition intelligence <span>↗</span></a>
            <div className={styles.miniFunnel}><i/><i/><i/><i/></div>
          </article>
          <article className={styles.featureCard} id="intelligence">
            <div className={styles.featureNumber}>03 / ACT</div><div className={styles.featureIcon}>✦</div>
            <h3>Make your data actionable with AI.</h3><p>Ask questions in plain language, investigate performance changes and get recommendations grounded in the data your store actually provides.</p>
            <a href="/app/insights">Meet your AI profit manager <span>↗</span></a>
            <div className={styles.aiMini}><span>✦</span><div><b>What changed this week?</b><small>Analyzing sales, spend and margin…</small></div></div>
          </article>
        </div>
      </section>

      <section className={styles.measureSection}>
        <div className={styles.measureCopy}><div className={styles.eyebrow}>BUILT FOR MULTI-CHANNEL COMMERCE</div><h2>One source of truth.<br/><span>Across every storefront.</span></h2><p>Stop stitching together disconnected reports. Track sales, profitability, customer value and marketing performance across the platforms you use to grow.</p><ul><li><b>Unified commerce reporting</b><span>Shopify, TikTok Shop, WooCommerce and eBay.</span></li><li><b>Profit-aware marketing</b><span>Bring product costs, refunds and ad spend into the same view.</span></li><li><b>Customer intelligence</b><span>Understand acquisition, repeat purchases and lifetime value.</span></li></ul></div>
        <div className={styles.stackVisual}><div className={styles.stackHeader}><span>CHANNEL PERFORMANCE</span><span>ALL STORES · 30 DAYS</span></div>{["Shopify","TikTok Shop","WooCommerce","eBay"].map((name,i)=><div className={styles.stackRow} key={name}><span className={styles.stackBadge}>{name.slice(0,1)}</span><b>{name}</b><div className={styles.stackTrack}><i style={{width:["88%","69%","54%","38%"][i]}}/></div><small>{["42%","27%","19%","12%"][i]}</small></div>)}<div className={styles.stackFooter}><span>Illustrative channel mix</span><b>Connected commerce view <span>↗</span></b></div></div>
      </section>

      <section className={styles.ctaSection} id="get-started">
        <div><div className={styles.eyebrow}>YOUR NEXT GROWTH DECISION STARTS HERE</div><h2>Make every growth dollar<br/><span>work harder.</span></h2><p>Connect your store and bring your business performance into focus.</p></div>
        <div className={styles.loginCard}><div className={styles.loginCardTop}><span className={styles.brandMark}>p</span><div><b>Get started</b><small>Open your commerce dashboard</small></div></div>
          <div className={styles.form}><a className={styles.primaryCta} href="/auth/login">Connect your Shopify store <span>→</span></a><small>No payment required during testing. Connect your Shopify store to open ProfitPilot.</small></div>
        </div>
      </section>
      <footer className={styles.footer}><a className={styles.brand} href="/"><span className={styles.brandMark}>p</span><span>profit<span className={styles.brandAccent}>pilot</span></span></a><span>Commerce performance, made clearer.</span><span>© 2026 ProfitPilot</span></footer>
    </main>
  );
}
