export type SupplierReorderInputs = {
  forecastDaily: number;
  demandVolatility: number;
  availableStock: number;
  leadTimeDays: number;
  targetCoverDays: number;
  minimumOrderQuantity?: number;
  orderMultiple?: number;
  zScore?: number;
};

export function calculateSupplierReorderPlan(input: SupplierReorderInputs) {
  const finite = (value: number, fallback = 0) => Number.isFinite(value) ? value : fallback;
  const forecastDaily = Math.max(0, finite(input.forecastDaily));
  const volatility = Math.max(0, finite(input.demandVolatility));
  const availableStock = Math.max(0, finite(input.availableStock));
  const leadTimeDays = Math.max(1, Math.min(180, Math.round(finite(input.leadTimeDays, 14))));
  const targetCoverDays = Math.max(1, Math.min(180, Math.round(finite(input.targetCoverDays, 30))));
  const minimumOrderQuantity = Math.max(1, Math.round(finite(input.minimumOrderQuantity ?? 1, 1)));
  const orderMultiple = Math.max(1, Math.round(finite(input.orderMultiple ?? 1, 1)));
  const zScore = Math.max(0, finite(input.zScore ?? 1.645, 1.645));

  const safetyStock = Math.ceil(zScore * volatility * Math.sqrt(leadTimeDays));
  const reorderPoint = Math.ceil(forecastDaily * leadTimeDays + safetyStock);
  const targetStock = Math.ceil(forecastDaily * (leadTimeDays + targetCoverDays) + safetyStock);
  const rawReorderQuantity = Math.max(0, targetStock - availableStock);
  const suggestedReorder = rawReorderQuantity > 0
    ? Math.ceil(Math.max(rawReorderQuantity, minimumOrderQuantity) / orderMultiple) * orderMultiple
    : 0;

  return {
    leadTimeDays,
    targetCoverDays,
    safetyStock,
    reorderPoint,
    targetStock,
    rawReorderQuantity,
    minimumOrderQuantity,
    orderMultiple,
    suggestedReorder,
  };
}
