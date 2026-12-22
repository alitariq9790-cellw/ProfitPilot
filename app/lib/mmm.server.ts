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
