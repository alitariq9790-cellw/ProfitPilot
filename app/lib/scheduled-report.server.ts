export function isExecutiveReportDue(cadence: string, lastSentAt: Date | null, now = new Date()): boolean {
  const interval = cadence === "daily" ? 86400000 : cadence === "weekly" ? 7 * 86400000 : null;
  if (interval === null || !Number.isFinite(now.getTime())) return false;
  if (lastSentAt === null) return true;
  return lastSentAt instanceof Date && Number.isFinite(lastSentAt.getTime()) && now.getTime() - lastSentAt.getTime() >= interval;
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character] || character);
}

export function buildExecutiveReportHtml(shop: string, currency: string, snapshot: {
  revenue: number; estimatedProfit: number; margin: number; shippingFees: number;
  paymentFees: number; refundRate: number; snapshotDate: Date;
}) {
  const money = (value: number) => /^[A-Z]{3}$/.test(currency)
    ? new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: 2 }).format(value)
    : `${value.toFixed(2)} ${escapeHtml(currency || "currency unavailable")}`;
  const date = snapshot.snapshotDate.toISOString().slice(0, 10);
  return `<!doctype html><html><body style="font-family:Arial,sans-serif;color:#172033">
    <h1>ProfitPilot executive summary</h1>
    <p>Store: <strong>${escapeHtml(shop)}</strong></p>
    <p>Latest saved 30-day snapshot · ${date}</p>
    <table cellpadding="8" cellspacing="0" border="1" style="border-collapse:collapse">
      <tr><td>Product revenue</td><td>${money(snapshot.revenue)}</td></tr>
      <tr><td>Estimated profit</td><td>${money(snapshot.estimatedProfit)}</td></tr>
      <tr><td>Estimated margin</td><td>${snapshot.margin.toFixed(1)}%</td></tr>
      <tr><td>Recorded shipping fees</td><td>${money(snapshot.shippingFees)}</td></tr>
      <tr><td>Recorded payment fees</td><td>${money(snapshot.paymentFees)}</td></tr>
      <tr><td>Refund rate</td><td>${(snapshot.refundRate * 100).toFixed(1)}%</td></tr>
    </table>
    <p><strong>Important:</strong> Profit is an estimate based on costs recorded in ProfitPilot. This is a management summary, not audited accounts or a cash-flow forecast.</p>
  </body></html>`;
}
