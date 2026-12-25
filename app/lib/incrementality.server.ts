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

// Regularized incomplete beta (continued fraction; Numerical Recipes form).
// Used for Student-t inference so small matched-pair samples do not rely on
// the overly optimistic normal approximation.
function betaContinuedFraction(a: number, b: number, x: number) {
  const maxIterations = 200;
  const epsilon = 3e-12;
  const floor = 1e-30;
  const qab = a + b, qap = a + 1, qam = a - 1;
  let c = 1;
  let d = 1 - qab * x / qap;
  if (Math.abs(d) < floor) d = floor;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= maxIterations; m++) {
    const m2 = 2 * m;
    let aa = m * (b - m) * x / ((qam + m2) * (a + m2));
    d = 1 + aa * d; if (Math.abs(d) < floor) d = floor;
    c = 1 + aa / c; if (Math.abs(c) < floor) c = floor;
    d = 1 / d; h *= d * c;
    aa = -(a + m) * (qab + m) * x / ((a + m2) * (qap + m2));
    d = 1 + aa * d; if (Math.abs(d) < floor) d = floor;
    c = 1 + aa / c; if (Math.abs(c) < floor) c = floor;
    d = 1 / d;
    const delta = d * c;
    h *= delta;
    if (Math.abs(delta - 1) < epsilon) break;
  }
  return h;
}

function logGamma(z: number): number {
  const coefficients = [676.5203681218851, -1259.1392167224028, 771.3234287776531,
    -176.6150291621406, 12.507343278686905, -0.13857109526572012,
    9.984369578019572e-6, 1.5056327351493116e-7];
  if (z < 0.5) return Math.log(Math.PI) - Math.log(Math.sin(Math.PI * z)) - logGamma(1 - z);
  let x = 0.9999999999998099;
  const shifted = z - 1;
  for (let i = 0; i < coefficients.length; i++) x += coefficients[i] / (shifted + i + 1);
  const t = shifted + coefficients.length - 0.5;
  return 0.5 * Math.log(2 * Math.PI) + (shifted + 0.5) * Math.log(t) - t + Math.log(x);
}

function regularizedBeta(x: number, a: number, b: number) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const front = Math.exp(logGamma(a + b) - logGamma(a) - logGamma(b) +
    a * Math.log(x) + b * Math.log1p(-x));
  if (x < (a + 1) / (a + b + 2)) return front * betaContinuedFraction(a, b, x) / a;
  return 1 - front * betaContinuedFraction(b, a, 1 - x) / b;
}

function studentTwoSidedPValue(tStatistic: number, degreesOfFreedom: number) {
  if (!Number.isFinite(tStatistic) || !Number.isInteger(degreesOfFreedom) || degreesOfFreedom < 1) return null;
  if (tStatistic === 0) return 1;
  const x = degreesOfFreedom / (degreesOfFreedom + tStatistic * tStatistic);
  return Math.max(0, Math.min(1, regularizedBeta(x, degreesOfFreedom / 2, 0.5)));
}

function studentTQuantile95(degreesOfFreedom: number) {
  if (!Number.isInteger(degreesOfFreedom) || degreesOfFreedom < 1) return null;
  let low = 0, high = 100;
  for (let i = 0; i < 80; i++) {
    const middle = (low + high) / 2;
    const p = studentTwoSidedPValue(middle, degreesOfFreedom);
    if (p === null) return null;
    if (p > 0.05) low = middle;
    else high = middle;
  }
  return (low + high) / 2;
}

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
  const geoOccurrences = new Map<string, number>();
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
    geoOccurrences.set(item.geoId, (geoOccurrences.get(item.geoId) ?? 0) + 1);
    const pair = grouped.get(item.pairId) ?? [];
    pair.push(item);
    grouped.set(item.pairId, pair);
  }
  const pairEffects: Array<{ pairId: string; effect: number }> = [];
  const treatmentPreMeans: number[] = [];
  const placeboEffects: number[] = [];
  for (const [pairId, pair] of grouped) {
    if (pair.length !== 2 || new Set(pair.map((item) => item.treatment)).size !== 2 ||
        new Set(pair.map((item) => item.geoId)).size !== 2 ||
        pair.some((item) => geoOccurrences.get(item.geoId) !== 1)) continue;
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
  const degreesOfFreedom = pairEffects.length - 1;
  const critical = studentTQuantile95(degreesOfFreedom);
  if (critical === null || !Number.isFinite(standardError)) {
    return { ...empty("insufficient_data", "Unable to calculate finite matched-pair uncertainty."), matchedPairs: pairEffects.length, pairEffects };
  }
  const lower = estimate - critical * standardError;
  const upper = estimate + critical * standardError;
  const tStatistic = standardError > 0 ? Math.abs(estimate / standardError) : (estimate === 0 ? 0 : Number.POSITIVE_INFINITY);
  const pValue = Number.isFinite(tStatistic) ? studentTwoSidedPValue(tStatistic, degreesOfFreedom) : 0;
  return {
    status: "estimate_only",
    reason: "Screening estimate only. Confidence interval and p-value use matched-pair Student-t inference; confirm pre-trends, placebo tests, statistical power, geo assignment, and contamination before causal or budget claims.",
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
