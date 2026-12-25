import assert from "node:assert/strict";
import { detectGrowthAlerts, forecastRevenue } from "../app/lib/growth-forecast.server.ts";

const start = new Date("2026-01-01T00:00:00.000Z");
const points = Array.from({ length: 70 }, (_, index) => {
  const date = new Date(start.getTime() + index * 86400000).toISOString().slice(0, 10);
  return { date, revenue: index < 42 ? 100 : 130, orders: 5 };
});
const forecast = forecastRevenue(points, 30);
assert.equal(forecast.status, "ready");
assert.ok((forecast.projectedRevenue ?? 0) > 3000);
assert.ok((forecast.upperRevenue ?? 0) >= (forecast.lowerRevenue ?? 0));
assert.equal(forecastRevenue(points.slice(0, 40)).status, "insufficient_data");
assert.equal(forecastRevenue([...points, points[69]]).status, "invalid_data");
assert.equal(forecastRevenue(points.filter((_, index) => index !== 20)).status, "invalid_data");
assert.equal(forecastRevenue(points.map((point, index) => index === 4 ? { ...point, revenue: -1 } : point)).status, "invalid_data");

const alerts = detectGrowthAlerts(
  { revenue: 9000, estimatedProfit: 100, marginPercent: 5, adSpend: 3000, newCustomers: 30, expenses: 500 },
  { revenue: 10000, estimatedProfit: 1500, marginPercent: 15, adSpend: 2000, newCustomers: 30, expenses: 200 },
);
assert.ok(alerts.some((alert) => alert.key === "margin_drop"));
assert.ok(alerts.some((alert) => alert.key === "ad_efficiency"));
assert.ok(alerts.some((alert) => alert.key === "cac_rise"));
assert.ok(alerts.some((alert) => alert.key === "expense_spike"));
assert.ok(alerts.some((alert) => alert.key === "negative_profit"));
assert.ok(detectGrowthAlerts(
  { revenue: 100, estimatedProfit: -5, marginPercent: -5, adSpend: 0, newCustomers: 0, expenses: 0 },
  null,
).some((alert) => alert.key === "negative_profit"));
assert.equal(detectGrowthAlerts({ revenue: 0, estimatedProfit: 0, marginPercent: 0, adSpend: 0, newCustomers: 0, expenses: 0 }, null).length, 0);
console.log("Growth alerts and conservative revenue forecast tests passed.");
