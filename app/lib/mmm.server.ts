export function solve(matrix: number[][], vector: number[]) {
  const n = vector.length;
  if (!n || matrix.length !== n || matrix.some((row) => row.length !== n)) return null;
  const a = matrix.map((row, i) => [...row, vector[i]]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let row = col + 1; row < n; row++) if (Math.abs(a[row][col]) > Math.abs(a[pivot][col])) pivot = row;
    if (!Number.isFinite(a[pivot][col]) || Math.abs(a[pivot][col]) < 1e-10) return null;
    [a[col], a[pivot]] = [a[pivot], a[col]];
    const divisor = a[col][col];
    for (let j = col; j <= n; j++) a[col][j] /= divisor;
    for (let row = 0; row < n; row++) {
      if (row === col) continue;
      const factor = a[row][col];
      for (let j = col; j <= n; j++) a[row][j] -= factor * a[col][j];
    }
  }
  const result = a.map((row) => row[n]);
  return result.every(Number.isFinite) ? result : null;
}

export function fitBayesianRidge(features: number[][], target: number[], priorPrecision = 8) {
  const width = features[0]?.length ?? 0;
  if (!width || features.length !== target.length || target.length <= width + 14 ||
      features.some((row) => row.length !== width || row.some((value) => !Number.isFinite(value))) ||
      target.some((value) => !Number.isFinite(value)) || !(priorPrecision > 0)) return null;
  const xtx = Array.from({ length: width }, () => Array(width).fill(0));
  const xty = Array(width).fill(0);
  for (let r = 0; r < features.length; r++) for (let i = 0; i < width; i++) {
    xty[i] += features[r][i] * target[r];
    for (let j = 0; j < width; j++) xtx[i][j] += features[r][i] * features[r][j];
  }
  for (let i = 1; i < width; i++) xtx[i][i] += priorPrecision;
  // Normal-Inverse-Gamma prior: beta | sigma² ~ N(0, sigma² * Lambda^-1),
  // sigma² ~ InvGamma(a0=2, b0=1e-6). The intercept is left unregularized.
  const beta = solve(xtx, xty);
  if (!beta) return null;
  const predictions = features.map((row) => row.reduce((sum, value, i) => sum + value * beta[i], 0));
  const mean = target.reduce((sum, value) => sum + value, 0) / target.length;
  const residual = target.reduce((sum, value, i) => sum + (value - predictions[i]) ** 2, 0);
  const total = target.reduce((sum, value) => sum + (value - mean) ** 2, 0);
  const alphaPosterior = 2 + target.length / 2;
  const betaPosterior = 1e-6 + Math.max(0, target.reduce((sum, value) => sum + value * value, 0) - beta.reduce((sum, value, index) => sum + value * xty[index], 0)) / 2;
  const posteriorDf = 2 * alphaPosterior;
  const betaScale = beta.map((_, index) => {
    const unit = Array.from({ length: width }, (_, i) => i === index ? 1 : 0);
    const column = solve(xtx, unit);
    return Math.sqrt(Math.max(0, betaPosterior / Math.max(1e-9, alphaPosterior) * (column?.[index] ?? 0)));
  });
  return { beta, betaScale, posteriorDf, predictions, precision: xtx, predictiveVarianceScale: betaPosterior / Math.max(1e-9, alphaPosterior), r2: total > 0 ? 1 - residual / total : 0 };
}


export type MmmDecisionDiagnostics = {
  modelAvailable: boolean;
  mmmBeatsBaseline: boolean | null;
  baselineImprovementPercent: number | null;
  holdoutWape: number | null;
  holdoutCoverage: number | null;
  residualLagOne: number | null;
  residualLagSeven: number | null;
  residualBiasPercent: number | null;
  unstableRankingCount: number;
  bootstrapUncertainCount: number;
  unstablePriorCount: number;
  highCorrelationCount: number;
  severeVifCount: number;
  adstockValidationFolds: number;
  adstockValidationWape: number | null;
  dataQualityWarningCount?: number;
};

export function evaluateMmmDecisionReadiness(input: MmmDecisionDiagnostics) {
  const diagnosticCounts = [input.unstableRankingCount, input.bootstrapUncertainCount, input.unstablePriorCount, input.highCorrelationCount, input.severeVifCount];
  const reasons = [
    ...(diagnosticCounts.some((value) => !Number.isInteger(value) || value < 0) ? ["One or more model stability diagnostic counts are invalid; decision readiness is blocked."] : []),
    ...((input.dataQualityWarningCount !== undefined && (!Number.isInteger(input.dataQualityWarningCount) || input.dataQualityWarningCount < 0)) ? ["The data-quality warning count is invalid; decision readiness is blocked."] : []),
    ...((input.dataQualityWarningCount ?? 0) > 0 ? ["Revenue or advertising-spend data-quality anomalies must be reviewed before budget decisions."] : []),
    ...(!Number.isInteger(input.adstockValidationFolds) || input.adstockValidationFolds < 2 ? ["Adstock validation fold count is invalid or insufficient."] : []),
    ...(!input.modelAvailable ? ["The underlying Shopify revenue or spend data is incomplete or insufficient."] : []),
    ...(input.mmmBeatsBaseline !== true ? ["MMM must outperform the best simple holdout baseline before channel estimates are used for budget decisions."] : []),
    ...(input.baselineImprovementPercent === null || !Number.isFinite(input.baselineImprovementPercent) || input.baselineImprovementPercent < 5 ? ["Predictive improvement over the best baseline is missing or below the 5% minimum."] : []),
    ...(input.holdoutWape === null || !Number.isFinite(input.holdoutWape) || input.holdoutWape < 0 || input.holdoutWape >= 50 ? ["Holdout WAPE is missing, invalid, or at least 50%."] : []),
    ...(input.holdoutCoverage === null || !Number.isFinite(input.holdoutCoverage) || input.holdoutCoverage < 85 || input.holdoutCoverage > 99 ? ["Holdout predictive interval coverage is missing or outside the acceptable 85–99% diagnostic band."] : []),
    ...(input.residualLagOne === null || !Number.isFinite(input.residualLagOne) || Math.abs(input.residualLagOne) >= 0.3 ? ["One-day residual autocorrelation is missing or exceeds the reliability threshold."] : []),
    ...(input.residualLagSeven === null || !Number.isFinite(input.residualLagSeven) || Math.abs(input.residualLagSeven) >= 0.2 ? ["Weekly residual autocorrelation is missing or exceeds the reliability threshold."] : []),
    ...(input.residualBiasPercent === null || !Number.isFinite(input.residualBiasPercent) || Math.abs(input.residualBiasPercent) >= 10 ? ["Mean holdout bias is missing or exceeds 10% of actual revenue."] : []),
    ...(input.unstableRankingCount > 0 ? ["Channel rankings are unstable across historical training windows."] : []),
    ...(input.bootstrapUncertainCount > 0 ? ["One or more channel bootstrap ranges cross zero or have weak sign consistency."] : []),
    ...(input.unstablePriorCount > 0 ? ["One or more channel estimates are sensitive to the Bayesian prior."] : []),
    ...(input.highCorrelationCount > 0 ? ["Channel spend is highly correlated, making separate channel contributions difficult to distinguish."] : []),
    ...(input.severeVifCount > 0 ? ["At least one channel has severe multicollinearity (VIF ≥ 10)."] : []),
    ...(input.adstockValidationFolds < 2 || input.adstockValidationWape === null || !Number.isFinite(input.adstockValidationWape) || input.adstockValidationWape < 0 || input.adstockValidationWape >= 100 ? ["Insufficient or invalid rolling-origin validation to select adstock reliably."] : []),
  ];
  return { decisionReady: input.modelAvailable && reasons.length === 0, reasons };
}


export function buildDailyRevenueSeries(dates: string[], orders: Array<{ date: string; revenue: number }>) {
  if (!dates.length || dates.some((date) => !/^\d{4}-\d{2}-\d{2}$/.test(date)) ||
      orders.some((order) => !/^\d{4}-\d{2}-\d{2}$/.test(order.date) || !Number.isFinite(order.revenue))) return null;
  const allowed = new Set(dates);
  const totals = new Map<string, number>();
  for (const order of orders) {
    if (!allowed.has(order.date)) continue;
    totals.set(order.date, (totals.get(order.date) ?? 0) + order.revenue);
  }
  return dates.map((date) => totals.get(date) ?? 0);
}

export function transformSpendWithAdstock(dailySpend: number[], decay: number, scaleEnd: number) {
  if (!dailySpend.length || dailySpend.some((value) => !Number.isFinite(value) || value < 0) ||
      !Number.isFinite(decay) || decay < 0 || decay >= 1 ||
      !Number.isInteger(scaleEnd) || scaleEnd < 1 || scaleEnd > dailySpend.length) return null;
  let adstock = 0;
  const values = dailySpend.map((spend) => {
    adstock = spend + decay * adstock;
    return Math.log1p(adstock);
  });
  const sorted = values.slice(0, scaleEnd).sort((a, b) => a - b);
  const scale = sorted[Math.floor(sorted.length * 0.9)] || 1;
  return values.map((value) => value / scale);
}


export type DailySpike = { date: string; value: number; baseline: number; ratio: number };

export function detectDailySpikes(
  dates: string[],
  values: number[],
  windowSize = 28,
  multiplier = 5,
): DailySpike[] {
  if (!dates.length || dates.length !== values.length ||
      !Number.isInteger(windowSize) || windowSize < 7 ||
      !Number.isFinite(multiplier) || multiplier <= 1 ||
      values.some((value) => !Number.isFinite(value) || value < 0)) return [];
  const spikes: DailySpike[] = [];
  for (let index = windowSize; index < values.length; index++) {
    const history = values.slice(index - windowSize, index).filter((value) => value > 0).sort((a, b) => a - b);
    if (history.length < 7) continue;
    const middle = Math.floor(history.length / 2);
    const baseline = history.length % 2 ? history[middle] : (history[middle - 1] + history[middle]) / 2;
    if (baseline > 0 && values[index] >= baseline * multiplier) {
      spikes.push({ date: dates[index], value: values[index], baseline, ratio: values[index] / baseline });
    }
  }
  return spikes;
}

export function validateCurrentOrderRevenue(currentTotal: number) {
  if (!Number.isFinite(currentTotal) || currentTotal < 0) return null;
  // Shopify currentTotalPriceSet is already adjusted for returns and refunds.
  return currentTotal;
}



export type DailySpendInput = { date: string; channel: string; amount: number };
export type DailySpendMergeResult = {
  points: DailySpendInput[];
  invalidRows: number;
  manualRowsOverridden: number;
};

export function mergeDailySpend(
  providerRows: DailySpendInput[],
  manualRows: DailySpendInput[],
): DailySpendMergeResult {
  const providerTotals = new Map<string, number>();
  const providerKeys = new Set<string>();
  let invalidRows = 0;
  let manualRowsOverridden = 0;
  const add = (rows: DailySpendInput[], provider: boolean) => {
    for (const row of rows) {
      const parsedDate = new Date(`${row.date}T00:00:00.000Z`);
      const channel = row.channel.trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(row.date) ||
          !Number.isFinite(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== row.date ||
          !channel || !Number.isFinite(row.amount) || row.amount < 0) {
        invalidRows++;
        continue;
      }
      const key = `${row.date}::${channel}`;
      if (!provider && providerKeys.has(key)) {
        manualRowsOverridden++;
        continue;
      }
      const total = (providerTotals.get(key) ?? 0) + row.amount;
      if (!Number.isFinite(total)) {
        invalidRows++;
        continue;
      }
      if (provider) providerKeys.add(key);
      providerTotals.set(key, total);
    }
  };
  add(providerRows, true);
  add(manualRows, false);
  return {
    points: [...providerTotals].map(([key, amount]) => {
      const [date, channel] = key.split("::");
      return { date, channel, amount };
    }),
    invalidRows,
    manualRowsOverridden,
  };
}
