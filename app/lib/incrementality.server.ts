export type GeoPeriodObservation = {
  pairId: string;
  geoId: string;
  treatment: "treatment" | "control";
  preDailyRevenue: number[];
  postDailyRevenue: number[];
};

export type IncrementalityResult = {
  status: "estimate_only" | "insufficient_data" | "invalid_data";
  reason: string | null;
  matchedPairs: number;
  estimate: number | null;
  liftPercent: number | null;
  standardError: number | null;
  confidenceInterval95: [number, number] | null;
  pValue: number | null;
  treatmentPreDailyRevenue: number | null;
  placeboEstimate: number | null;
  preTrendStatus: "not_assessed" | "no_obvious_drift" | "warning";
  pairEffects: Array<{ pairId: string; effect: number }>;
};

function mean(values: number[]) {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

// Matched-geo difference-in-differences. Each pair must contain one treatment
// and one control geo with equal-length pre/post daily revenue observations.
// This estimates an average daily revenue effect; it is not a randomized test.
export function evaluateGeoIncrementality(
  observations: GeoPeriodObservation[],
  minimumDaysPerPeriod = 14,
  minimumMatchedPairs = 8,
): IncrementalityResult {
  const empty = (status: IncrementalityResult["status"], reason: string): IncrementalityResult => ({
    status, reason, matchedPairs: 0, estimate: null, liftPercent: null,
    standardError: null, confidenceInterval95: null, pValue: null,
    treatmentPreDailyRevenue: null, placeboEstimate: null, preTrendStatus: "not_assessed", pairEffects: [],
  });
  if (!Array.isArray(observations) || !Number.isInteger(minimumDaysPerPeriod) ||
      minimumDaysPerPeriod < 2 || !Number.isInteger(minimumMatchedPairs) || minimumMatchedPairs < 2) {
    return empty("invalid_data", "Invalid experiment input or minimum sample settings.");
  }
  const grouped = new Map<string, GeoPeriodObservation[]>();
  for (const item of observations) {
    if (!item || typeof item.pairId !== "string" || !item.pairId.trim() ||
        typeof item.geoId !== "string" || !item.geoId.trim() ||
        !["treatment", "control"].includes(item.treatment) ||
        !Array.isArray(item.preDailyRevenue) || !Array.isArray(item.postDailyRevenue) ||
        item.preDailyRevenue.length < minimumDaysPerPeriod ||
        item.postDailyRevenue.length < minimumDaysPerPeriod ||
        [...item.preDailyRevenue, ...item.postDailyRevenue].some((value) => !Number.isFinite(value) || value < 0)) {
      return empty("invalid_data", "Every geo needs valid, non-negative daily revenue and enough observations in both periods.");
    }
    const pair = grouped.get(item.pairId) ?? [];
    pair.push(item);
    grouped.set(item.pairId, pair);
  }
  const pairEffects: Array<{ pairId: string; effect: number }> = [];
  const treatmentPreMeans: number[] = [];
  const placeboEffects: number[] = [];
  for (const [pairId, pair] of grouped) {
    if (pair.length !== 2 || new Set(pair.map((item) => item.treatment)).size !== 2 ||
        new Set(pair.map((item) => item.geoId)).size !== 2) continue;
    const treated = pair.find((item) => item.treatment === "treatment")!;
    const control = pair.find((item) => item.treatment === "control")!;
    if (treated.preDailyRevenue.length !== control.preDailyRevenue.length ||
        treated.postDailyRevenue.length !== control.postDailyRevenue.length ||
        treated.preDailyRevenue.length !== control.preDailyRevenue.length) {
      return empty("invalid_data", "Matched treatment and control geos must have equal pre- and post-period lengths.");
    }
    const treatedPre = mean(treated.preDailyRevenue);
    const controlPre = mean(control.preDailyRevenue);
    const treatedPost = mean(treated.postDailyRevenue);
    const controlPost = mean(control.postDailyRevenue);
    const effect = (treatedPost - treatedPre) - (controlPost - controlPre);
    if (![treatedPre, controlPre, treatedPost, controlPost, effect].every(Number.isFinite)) {
      return empty("invalid_data", "Revenue aggregation produced a non-finite result.");
    }
    treatmentPreMeans.push(treatedPre);
    // Split the pre-period into two chronological halves and run a placebo DiD.
    // A large apparent effect before treatment is evidence against parallel trends.
    const split = Math.floor(treated.preDailyRevenue.length / 2);
    const placeboEffect =
      (mean(treated.preDailyRevenue.slice(split)) - mean(treated.preDailyRevenue.slice(0, split))) -
      (mean(control.preDailyRevenue.slice(split)) - mean(control.preDailyRevenue.slice(0, split)));
    if (Number.isFinite(placeboEffect)) placeboEffects.push(placeboEffect);
    pairEffects.push({ pairId, effect });
  }
  if (pairEffects.length < minimumMatchedPairs) {
    return { ...empty("insufficient_data", `At least ${minimumMatchedPairs} complete matched geo pairs are required.`), matchedPairs: pairEffects.length, pairEffects };
  }
  const estimate = mean(pairEffects.map((pair) => pair.effect));
  const treatmentPreDailyRevenue = mean(treatmentPreMeans);
  const placeboEstimate = placeboEffects.length === pairEffects.length ? mean(placeboEffects) : null;
  const preTrendStatus = placeboEstimate === null
    ? "not_assessed"
    : Math.abs(placeboEstimate) > treatmentPreDailyRevenue * 0.05
      ? "warning"
      : "no_obvious_drift";
  if (treatmentPreDailyRevenue <= 0) {
    return { ...empty("insufficient_data", "Treatment geos need positive pre-period revenue to calculate a percentage lift."), matchedPairs: pairEffects.length, pairEffects };
  }
  const variance = pairEffects.reduce((sum, pair) => sum + (pair.effect - estimate) ** 2, 0) / (pairEffects.length - 1);
  const standardError = Math.sqrt(variance / pairEffects.length);
  const lower = estimate - 1.96 * standardError;
  const upper = estimate + 1.96 * standardError;
  const z = standardError > 0 ? Math.abs(estimate / standardError) : (estimate === 0 ? 0 : Number.POSITIVE_INFINITY);
  const t = 1 / (1 + 0.2316419 * z);
  const density = 0.3989422804014327 * Math.exp(-0.5 * z * z);
  const tail = density * (0.319381530 * t - 0.356563782 * t ** 2 + 1.781477937 * t ** 3 - 1.821255978 * t ** 4 + 1.330274429 * t ** 5);
  const pValue = Number.isFinite(z) ? Math.max(0, Math.min(1, 2 * tail)) : 0;
  return {
    status: "estimate_only",
    reason: "Screening estimate only. Confirm pre-trends, placebo tests, power, geo assignment, and contamination before making causal or budget claims.",
    matchedPairs: pairEffects.length,
    estimate,
    liftPercent: estimate / treatmentPreDailyRevenue * 100,
    standardError,
    confidenceInterval95: [lower, upper],
    pValue,
    treatmentPreDailyRevenue,
    placeboEstimate,
    preTrendStatus,
    pairEffects,
  };
}
