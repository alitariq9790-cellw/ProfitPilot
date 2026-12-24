export function calculateBlendedLtvCac(input: { lifetimeRevenue: number[]; marketingSpend: number; acquiredCustomers: number }) {
  const values = input.lifetimeRevenue.filter((value) => Number.isFinite(value) && value >= 0);
  const averageRevenueLtv = values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
  const cac = input.marketingSpend > 0 && input.acquiredCustomers > 0 ? input.marketingSpend / input.acquiredCustomers : null;
  const ratio = averageRevenueLtv !== null && cac !== null && cac > 0 ? averageRevenueLtv / cac : null;
  return { averageRevenueLtv, cac, ratio, sampleSize: values.length };
}
