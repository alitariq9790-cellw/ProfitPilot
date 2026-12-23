export type ReorderPlanInput = {
  forecastDailyDemand: number;
  dailyDemandStd: number;
  leadTimeDays: number;
  available: number;
  incoming: number;
  reviewPeriodDays?: number;
  serviceLevelZ?: number;
};

export type ReorderPlan = {
  safetyStock: number;
  reorderPoint: number;
  orderUpToLevel: number;
  inventoryPosition: number;
  suggestedReorder: number | null;
  reviewPeriodDays: number;
  serviceLevelZ: number;
};

export function calculateReorderPlan(input: ReorderPlanInput): ReorderPlan {
  const values = [input.forecastDailyDemand, input.dailyDemandStd, input.leadTimeDays, input.available, input.incoming];
  if (values.some((value) => !Number.isFinite(value)) ||
      input.forecastDailyDemand < 0 || input.dailyDemandStd < 0 ||
      input.leadTimeDays < 1 || input.leadTimeDays > 365 ||
      input.available < 0 || input.incoming < 0 ||
      !Number.isInteger(input.available) || !Number.isInteger(input.incoming)) {
    throw new Error("Invalid inventory reorder inputs.");
  }
  const reviewPeriodDays = input.reviewPeriodDays ?? 14;
  const serviceLevelZ = input.serviceLevelZ ?? 1.645;
  if (!Number.isInteger(reviewPeriodDays) || reviewPeriodDays < 1 || reviewPeriodDays > 90 ||
      !Number.isFinite(serviceLevelZ) || serviceLevelZ <= 0 || serviceLevelZ > 3.5) {
    throw new Error("Invalid inventory planning policy.");
  }
  const safetyStock = Math.ceil(serviceLevelZ * input.dailyDemandStd * Math.sqrt(input.leadTimeDays));
  const reorderPoint = Math.ceil(input.forecastDailyDemand * input.leadTimeDays + safetyStock);
  const orderUpToLevel = Math.ceil(input.forecastDailyDemand * (input.leadTimeDays + reviewPeriodDays) + safetyStock);
  const inventoryPosition = input.available + input.incoming;
  return {
    safetyStock,
    reorderPoint,
    orderUpToLevel,
    inventoryPosition,
    suggestedReorder: input.forecastDailyDemand > 0 ? Math.max(0, orderUpToLevel - inventoryPosition) : null,
    reviewPeriodDays,
    serviceLevelZ,
  };
}
