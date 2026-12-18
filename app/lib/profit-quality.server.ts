export type ProfitQualityInput = {
  totalCogsUnits: number;
  knownCostUnits: number;
  missingCostUnits: number;
  refundDataIncomplete: boolean;
  reachedSafetyLimit: boolean;
  expenseCount: number;
};

/**
 * Describes source-data coverage without pretending that a percentage is an
 * accounting accuracy score. A complete Shopify COGS feed does not prove that
 * every real-world operating expense has been entered.
 */
export function assessProfitDataQuality(input: ProfitQualityInput) {
  const costCoveragePercent = input.totalCogsUnits > 0
    ? Math.max(0, Math.min(100, (input.knownCostUnits / input.totalCogsUnits) * 100))
    : null;

  const issues: string[] = [];
  if (input.totalCogsUnits === 0) issues.push("No sold-unit cost coverage can be measured for this period.");
  if (input.missingCostUnits > 0) issues.push(`${input.missingCostUnits} sold or non-restocked units have no known product cost.`);
  if (input.refundDataIncomplete) issues.push("Some refund transactions or refund connections need review.");
  if (input.reachedSafetyLimit) issues.push("The order reporting safety limit was reached; the period may be incomplete.");
  if (input.expenseCount === 0) issues.push("No manual business expenses were recorded for this period.");

  const completeForLoadedSources = input.totalCogsUnits > 0
    && input.missingCostUnits === 0
    && !input.refundDataIncomplete
    && !input.reachedSafetyLimit;

  return {
    costCoveragePercent,
    knownCostUnits: input.knownCostUnits,
    totalCogsUnits: input.totalCogsUnits,
    missingCostUnits: input.missingCostUnits,
    refundStatus: input.refundDataIncomplete ? "Review required" : "No incomplete refunds detected in loaded orders",
    expenseStatus: input.expenseCount === 0 ? "No expenses recorded" : `${input.expenseCount} expense entries recorded; verify all costs are included`,
    status: completeForLoadedSources && input.expenseCount > 0 ? "Good source coverage" : "Needs review",
    issues,
    disclaimer: "This is a source-data coverage check, not an accounting audit. Unentered expenses, taxes, duties, inventory adjustments and timing differences can still change actual profit.",
  };
}
