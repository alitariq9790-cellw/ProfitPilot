export type CreativeDailyMetric = {
  externalAccountId: string; currency: string; adId: string; adName: string;
  spendDate: Date | string; spend: number; impressions: number; clicks: number;
  purchases: number; purchaseValue: number; frequency?: number | null;
};

type PeriodMetrics = { spend: number; impressions: number; clicks: number; purchases: number; value: number; ctr: number; cpm: number; cpa: number | null; roas: number | null; frequency: number };

function median(values: number[]): number {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return 0;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}
function dayNumber(value: Date | string): number {
  const date = value instanceof Date ? value : new Date(value);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}
function summarize(rows: CreativeDailyMetric[]): PeriodMetrics {
  const totals = rows.reduce((acc, row) => {
    acc.spend += Math.max(0, Number(row.spend) || 0);
    acc.impressions += Math.max(0, Number(row.impressions) || 0);
    acc.clicks += Math.max(0, Number(row.clicks) || 0);
    acc.purchases += Math.max(0, Number(row.purchases) || 0);
    acc.value += Math.max(0, Number(row.purchaseValue) || 0);
    acc.frequencyWeighted += Math.max(0, Number(row.frequency) || 0) * Math.max(0, Number(row.impressions) || 0);
    return acc;
  }, { spend: 0, impressions: 0, clicks: 0, purchases: 0, value: 0, frequencyWeighted: 0 });
  return { spend: totals.spend, impressions: totals.impressions, clicks: totals.clicks, purchases: totals.purchases, value: totals.value,
    ctr: totals.impressions ? totals.clicks / totals.impressions * 100 : 0,
    cpm: totals.impressions ? totals.spend / totals.impressions * 1000 : 0,
    cpa: totals.purchases ? totals.spend / totals.purchases : null,
    roas: totals.spend ? totals.value / totals.spend : null,
    frequency: totals.impressions ? totals.frequencyWeighted / totals.impressions : 0 };
}

/** Account- and currency-isolated creative benchmarks plus diagnostic fatigue signals. */
export function analyzeCreativePerformance(input: CreativeDailyMetric[], options: { minImpressions?: number; minSpend?: number } = {}) {
  const minImpressions = Math.max(1, options.minImpressions ?? 1000);
  const minSpend = Math.max(0, options.minSpend ?? 1);
  const grouped = new Map<string, CreativeDailyMetric[]>();
  for (const row of input) {
    if (!row.adId || !row.externalAccountId || !row.currency) continue;
    const key = [row.externalAccountId, row.currency, row.adId].join("::");
    const rows = grouped.get(key) ?? [];
    rows.push(row); grouped.set(key, rows);
  }
  const creatives = [...grouped.entries()].map(([key, rows]) => {
    const total = summarize(rows);
    const days = rows.map((row) => dayNumber(row.spendDate)).filter(Number.isFinite);
    const latest = days.length ? Math.max(...days) : 0;
    const recentStart = latest - 6 * 86400000;
    const priorStart = latest - 13 * 86400000;
    const previous = summarize(rows.filter((row) => { const day = dayNumber(row.spendDate); return day >= priorStart && day < recentStart; }));
    const recent = summarize(rows.filter((row) => { const day = dayNumber(row.spendDate); return day >= recentStart && day <= latest; }));
    return { key, accountId: rows[0].externalAccountId, currency: rows[0].currency, adId: rows[0].adId,
      adName: rows.reduce((latestRow, row) => dayNumber(row.spendDate) >= dayNumber(latestRow.spendDate) ? row : latestRow).adName,
      total, previous, recent };
  });
  const benchmarkGroups = new Map<string, typeof creatives>();
  for (const row of creatives) {
    const groupKey = row.accountId + "::" + row.currency;
    const group = benchmarkGroups.get(groupKey) ?? [];
    group.push(row); benchmarkGroups.set(groupKey, group);
  }
  const benchmarks = [...benchmarkGroups.entries()].map(([groupKey, group]) => {
    const eligible = group.filter((row) => row.total.impressions >= minImpressions && row.total.spend >= minSpend);
    return { groupKey, accountId: group[0]?.accountId ?? "", currency: group[0]?.currency ?? "",
      eligibleCreatives: eligible.length, minImpressions, minSpend,
      medianCtr: median(eligible.map((row) => row.total.ctr)),
      medianCpm: median(eligible.map((row) => row.total.cpm)),
      medianCpa: median(eligible.flatMap((row) => row.total.cpa == null ? [] : [row.total.cpa])),
      medianRoas: median(eligible.flatMap((row) => row.total.roas == null ? [] : [row.total.roas])) };
  });
  const benchmarkByGroup = new Map(benchmarks.map((row) => [row.groupKey, row]));
  const comparisons = creatives.map((row) => {
    const benchmark = benchmarkByGroup.get(row.accountId + "::" + row.currency)!;
    const eligible = row.total.impressions >= minImpressions && row.total.spend >= minSpend && benchmark.eligibleCreatives >= 3;
    const ctrIndex = benchmark.medianCtr > 0 ? row.total.ctr / benchmark.medianCtr : null;
    const roasIndex = benchmark.medianRoas > 0 && row.total.roas != null ? row.total.roas / benchmark.medianRoas : null;
    const label = !eligible ? "Insufficient benchmark sample" :
      (ctrIndex != null && ctrIndex >= 1.15 && roasIndex != null && roasIndex >= 1.1) ? "Above account median" :
      (ctrIndex != null && ctrIndex < 0.8 && roasIndex != null && roasIndex < 0.8) ? "Below account median" : "Mixed account signals";
    return { key: row.key, adId: row.adId, adName: row.adName, accountId: row.accountId, currency: row.currency, impressions: row.total.impressions,
      spend: row.total.spend, ctr: row.total.ctr, roas: row.total.roas, ctrIndex, roasIndex, label,
      note: eligible ? "Compared with at least three eligible creatives in the same ad account and currency." : "Need at least three eligible creatives in this account/currency, each with the configured impression and spend minimum." };
  });
  const fatigue = creatives.flatMap((row) => {
    const p = row.previous, r = row.recent;
    if (p.impressions < minImpressions || r.impressions < minImpressions || p.spend < minSpend || r.spend < minSpend) return [];
    const signals: string[] = [];
    if (r.frequency >= 2.5 && p.ctr > 0 && r.ctr <= p.ctr * 0.8) signals.push("frequency is at least 2.5 and CTR fell 20% or more");
    if (p.cpm > 0 && r.cpm >= p.cpm * 1.25 && p.ctr > 0 && r.ctr < p.ctr) signals.push("CPM rose at least 25% while CTR declined");
    if (p.cpa != null && r.cpa != null && p.purchases >= 3 && r.purchases >= 3 && r.cpa >= p.cpa * 1.25) signals.push("CPA rose at least 25% with three or more purchases in each period");
    return signals.length ? [{ key: row.key, adId: row.adId, adName: row.adName, currency: row.currency, signals,
      previous: p, recent: r, severity: signals.length >= 2 ? "high" as const : "watch" as const }] : [];
  }).sort((a, b) => b.signals.length - a.signals.length);
  return { benchmarks, comparisons: comparisons.sort((a, b) => (b.spend - a.spend)), fatigue };
}
