export type GeoOrder = { date: string; revenue: number; region: string };

export function recalculateGeoSnapshot(input: {
  orders: GeoOrder[];
  treatment: string[];
  control: string[];
  preStart: string;
  postStart: string;
  postEnd: string;
  preDays: number;
}) {
  const { orders, treatment, control, preStart, postStart, postEnd, preDays } = input;
  const dayMs = 86400000;
  const start = new Date(preStart + "T00:00:00.000Z");
  const testStart = new Date(postStart + "T00:00:00.000Z");
  const end = new Date(postEnd + "T00:00:00.000Z");
  const validDate = (d: Date, value: string) => Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === value;
  const validIsoDay = (value: string) => /^\\d{4}-\\d{2}-\\d{2}$/.test(value) && validDate(new Date(value + "T00:00:00.000Z"), value);
  if (!validDate(start, preStart) || !validDate(testStart, postStart) || !validDate(end, postEnd) ||
      !Number.isInteger(preDays) || preDays < 14 || preDays > 90 || start.getTime() + preDays * dayMs !== testStart.getTime() ||
      end < testStart || treatment.length < 2 || control.length < 2 ||
      new Set([...treatment, ...control]).size !== treatment.length + control.length ||
      orders.some(o => !/^\d{4}-\d{2}-\d{2}$/.test(o.date) || !Number.isFinite(o.revenue) || o.revenue < 0)) {
    throw new Error("Invalid geo experiment inputs.");
  }
  const postDays = Math.floor((end.getTime() - testStart.getTime()) / dayMs) + 1;
  const totals = new Map<string, number>();
  for (const order of orders) if (order.region && order.date >= preStart && order.date <= postEnd) {
    const key = order.region + "::" + order.date;
    totals.set(key, (totals.get(key) ?? 0) + order.revenue);
  }
  const dailyAverage = (regions: string[], from: string, days: number) => {
    let total = 0;
    for (const region of regions) for (let i = 0; i < days; i++) {
      const date = new Date(from + "T00:00:00.000Z"); date.setUTCDate(date.getUTCDate() + i);
      total += totals.get(region + "::" + date.toISOString().slice(0, 10)) ?? 0;
    }
    return total / (regions.length * days);
  };
  const treatmentPre = dailyAverage(treatment, preStart, preDays);
  const treatmentPost = dailyAverage(treatment, postStart, postDays);
  const controlPre = dailyAverage(control, preStart, preDays);
  const controlPost = dailyAverage(control, postStart, postDays);
  const liftPerRegionDay = (treatmentPost - treatmentPre) - (controlPost - controlPre);
  const allRegions = [...treatment, ...control];
  const choose = (items: string[], size: number, startAt = 0, chosen: string[] = []): string[][] => {
    if (chosen.length === size) return [[...chosen]];
    const out: string[][] = [];
    for (let i = startAt; i <= items.length - (size - chosen.length); i++) out.push(...choose(items, size, i + 1, [...chosen, items[i]]));
    return out;
  };
  const assignments = allRegions.length <= 12 ? choose(allRegions, treatment.length) : [];
  let extreme = 0;
  for (const assigned of assignments) {
    const assignedSet = new Set(assigned), other = allRegions.filter(region => !assignedSet.has(region));
    const placebo = (dailyAverage(assigned, postStart, postDays) - dailyAverage(assigned, preStart, preDays)) -
      (dailyAverage(other, postStart, postDays) - dailyAverage(other, preStart, preDays));
    if (Math.abs(placebo) >= Math.abs(liftPerRegionDay) - 1e-9) extreme++;
  }
  const treatedPre = Array.from({length: preDays}, (_, i) => {
    const d = new Date(start); d.setUTCDate(d.getUTCDate() + i);
    return treatment.reduce((sum, region) => sum + (totals.get(region + "::" + d.toISOString().slice(0,10)) ?? 0), 0) / treatment.length;
  });
  const controlPreSeries = Array.from({length: preDays}, (_, i) => {
    const d = new Date(start); d.setUTCDate(d.getUTCDate() + i);
    return control.reduce((sum, region) => sum + (totals.get(region + "::" + d.toISOString().slice(0,10)) ?? 0), 0) / control.length;
  });
  const slope = (values: number[]) => {
    const center = (values.length - 1) / 2;
    const denominator = values.reduce((sum, _, i) => sum + (i-center)**2, 0);
    return denominator ? values.reduce((sum, value, i) => sum + (i-center)*value, 0) / denominator : 0;
  };
  const preTrendGap = slope(treatedPre) - slope(controlPreSeries);
  const preTrendGapPercent = treatmentPre > 0 ? preTrendGap * Math.max(1, preDays - 1) / treatmentPre * 100 : null;
  return {
    available: true, treatment, control, preDays, preStart, postStart, postEnd,
    treatmentPre, treatmentPost, controlPre, controlPost, liftPerRegionDay,
    liftPercent: treatmentPre > 0 ? liftPerRegionDay / treatmentPre * 100 : null,
    incrementalRevenue: liftPerRegionDay * treatment.length * postDays,
    postDays, permutationPValue: assignments.length ? extreme / assignments.length : null,
    assignmentsTested: assignments.length, preTrendGap,
    treatedPreTrend: slope(treatedPre), controlPreTrend: slope(controlPreSeries),
    preTrendGapPercent,
    preTrendStatus: preTrendGapPercent === null ? "not_assessed" : Math.abs(preTrendGapPercent) > 10 ? "warning" : "no_obvious_drift",
    note: "Server-recalculated from the complete Shopify order scan. Observational estimate; not randomized causal proof.",
  };
}
