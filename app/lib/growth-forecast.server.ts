export type DailyRevenuePoint = { date: string; revenue: number; orders: number };

export type RevenueForecast = {
  status: "ready" | "insufficient_data" | "invalid_data";
  reason: string;
  observedDays: number;
  baselineDailyRevenue: number | null;
  recentDailyRevenue: number | null;
  trendPercent: number | null;
  projectedRevenue: number | null;
  lowerRevenue: number | null;
  upperRevenue: number | null;
  horizonDays: number;
};

const DAY_MS = 86_400_000;
const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;

function validDay(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + "T00:00:00.000Z");
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/**
 * A transparent, conservative revenue projection. Requires a complete daily
 * series supplied by the caller; it does not infer missing days as zero.
 */
export function forecastRevenue(
  points: DailyRevenuePoint[],
  horizonDays = 30,
  minimumDays = 56,
): RevenueForecast {
  const empty = (status: RevenueForecast["status"], reason: string): RevenueForecast => ({
    status, reason, observedDays: Array.isArray(points) ? points.length : 0,
    baselineDailyRevenue: null, recentDailyRevenue: null, trendPercent: null,
    projectedRevenue: null, lowerRevenue: null, upperRevenue: null, horizonDays,
  });
  if (!Array.isArray(points) || !Number.isInteger(horizonDays) || horizonDays < 1 ||
      horizonDays > 90 || !Number.isInteger(minimumDays) || minimumDays < 28 ||
      points.some((point) => !point || !validDay(point.date) ||
        !Number.isFinite(point.revenue) || point.revenue < 0 ||
        !Number.isInteger(point.orders) || point.orders < 0)) {
    return empty("invalid_data", "Forecast input contains invalid dates, metrics or horizon settings.");
  }
  const sorted = [...points].sort((a, b) => a.date.localeCompare(b.date));
  if (new Set(sorted.map((point) => point.date)).size !== sorted.length) {
    return empty("invalid_data", "Daily revenue data contains duplicate dates.");
  }
  for (let index = 1; index < sorted.length; index++) {
    const previous = new Date(sorted[index - 1].date + "T00:00:00.000Z").getTime();
    const current = new Date(sorted[index].date + "T00:00:00.000Z").getTime();
    if (current - previous !== DAY_MS) return empty("invalid_data", "Daily revenue history has gaps; missing days must be reconciled before forecasting.");
  }
  if (sorted.length < minimumDays) {
    return empty("insufficient_data", `At least ${minimumDays} consecutive days are required; ${sorted.length} were supplied.`);
  }
  const recent = sorted.slice(-28).map((point) => point.revenue);
  const baseline = sorted.slice(-56, -28).map((point) => point.revenue);
  const baselineDailyRevenue = mean(baseline);
  const recentDailyRevenue = mean(recent);
  const rawTrend = baselineDailyRevenue > 0
    ? (recentDailyRevenue - baselineDailyRevenue) / baselineDailyRevenue
    : recentDailyRevenue > 0 ? 1 : 0;
  const trendPercent = Math.max(-50, Math.min(100, rawTrend * 100));
  const dailyChange = (recentDailyRevenue - baselineDailyRevenue) / 28;
  let projectedRevenue = 0;
  for (let day = 1; day <= horizonDays; day++) {
    const dampedTrend = recentDailyRevenue + dailyChange * Math.min(day, 14) * 0.5;
    projectedRevenue += Math.max(0, dampedTrend);
  }
  const variance = recent.reduce((sum, value) => sum + (value - recentDailyRevenue) ** 2, 0) / Math.max(1, recent.length - 1);
  const standardError = Math.sqrt(variance / recent.length) * Math.sqrt(horizonDays);
  const uncertainty = 1.96 * standardError * horizonDays;
  return {
    status: "ready",
    reason: "Directional projection from the latest 28 days versus the preceding 28 days, with trend dampening and a volatility-based range. It is not a causal or seasonality-adjusted forecast.",
    observedDays: sorted.length,
    baselineDailyRevenue,
    recentDailyRevenue,
    trendPercent,
    projectedRevenue,
    lowerRevenue: Math.max(0, projectedRevenue - uncertainty),
    upperRevenue: projectedRevenue + uncertainty,
    horizonDays,
  };
}

export type GrowthAlertMetrics = {
  revenue: number;
  estimatedProfit: number;
  marginPercent: number;
  adSpend: number;
  newCustomers: number;
  expenses: number;
};

export type GrowthAlert = { key: string; severity: "warning" | "critical"; title: string; detail: string };

export function detectGrowthAlerts(current: GrowthAlertMetrics, previous: GrowthAlertMetrics | null): GrowthAlert[] {
  const valid = (metrics: GrowthAlertMetrics) =>
    [metrics.revenue, metrics.adSpend, metrics.newCustomers, metrics.expenses].every((value) => Number.isFinite(value) && value >= 0) &&
    Number.isFinite(metrics.estimatedProfit) && Number.isFinite(metrics.marginPercent);
  if (!valid(current) || (previous && !valid(previous))) return [];
  const alerts: GrowthAlert[] = [];
  if (previous) {
    const marginDrop = previous.marginPercent - current.marginPercent;
    if (marginDrop >= 3) alerts.push({
      key: "margin_drop", severity: marginDrop >= 8 ? "critical" : "warning",
      title: "Profit margin is falling",
      detail: `Estimated margin fell ${marginDrop.toFixed(1)} percentage points versus the previous period. Check product costs, discounts, refunds, shipping and payment fees.`,
    });
    if (previous.adSpend > 0 && previous.revenue > 0) {
      const spendChange = (current.adSpend - previous.adSpend) / previous.adSpend;
      const revenueChange = (current.revenue - previous.revenue) / previous.revenue;
      if (spendChange >= 0.2 && spendChange - revenueChange >= 0.2) alerts.push({
        key: "ad_efficiency", severity: spendChange - revenueChange >= 0.5 ? "critical" : "warning",
        title: "Advertising spend is outpacing revenue",
        detail: `Ad spend changed ${(spendChange * 100).toFixed(1)}% while revenue changed ${(revenueChange * 100).toFixed(1)}%. Review channel and campaign efficiency before increasing budgets.`,
      });
    }
    const currentCac = current.newCustomers > 0 ? current.adSpend / current.newCustomers : null;
    const previousCac = previous.newCustomers > 0 ? previous.adSpend / previous.newCustomers : null;
    if (currentCac !== null && previousCac !== null && previousCac > 0 && currentCac / previousCac - 1 >= 0.2) {
      const rise = (currentCac / previousCac - 1) * 100;
      alerts.push({ key: "cac_rise", severity: rise >= 50 ? "critical" : "warning", title: "Blended acquisition cost is rising",
        detail: `Blended spend per first-time buyer increased ${rise.toFixed(1)}%. This is a store-wide estimate, not channel-attributed CAC.` });
    }
    if (previous.expenses > 0 && current.expenses / previous.expenses >= 2 && current.expenses - previous.expenses >= 100) {
      alerts.push({ key: "expense_spike", severity: "warning", title: "Recorded expenses are unusually high",
        detail: `Recorded expenses are ${(current.expenses / previous.expenses).toFixed(1)}x the previous period. Check for duplicate, late or unexpected entries.` });
    }
  }
  if (current.estimatedProfit < 0) alerts.push({
    key: "negative_profit", severity: "critical", title: "Estimated profit is negative",
    detail: "Recorded costs exceed estimated revenue contribution. Confirm missing costs and refunds before making changes.",
  });
  return alerts;
}
