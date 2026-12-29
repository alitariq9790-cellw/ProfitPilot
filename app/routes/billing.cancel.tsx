export default function BillingCancelled() {
  return <main style={{ maxWidth: 680, margin: "80px auto", padding: 24, color: "#173354", fontFamily: "Inter,system-ui,sans-serif" }}>
    <h1>Checkout not completed</h1>
    <p>No ProfitPilot subscription access was activated. You can return to the pricing page and try again.</p>
    <a href="/billing">Return to plans</a>
  </main>;
}
