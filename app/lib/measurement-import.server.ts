import { parseCsvRows, parseStrictIsoDate } from "./csv-import.server.js";

export type ImportedDailyOrder = { date: string; revenue: number; region: string };
export type ImportedDailySpend = { date: string; channel: "Meta" | "Google"; spend: number };
export type HistoricalMeasurementData = {
  currency: string;
  startDate: string;
  endDate: string;
  orderCount: number;
  spendRowCount: number;
  dailyOrders: ImportedDailyOrder[];
  dailySpend: ImportedDailySpend[];
  warnings: string[];
};

function headerKey(value: string) {
  return value.replace(/^\uFEFF/, "").toLowerCase().replace(/[^a-z0-9]/g, "");
}
function column(headers: string[], aliases: string[]) {
  const normalized = headers.map(headerKey);
  for (const alias of aliases) {
    const index = normalized.indexOf(headerKey(alias));
    if (index >= 0) return index;
  }
  return -1;
}
function amount(value: string, label: string, allowBlank = false) {
  const cleaned = value.trim().replace(/[$£€₹,\s]/g, "").replace(/^\((.*)\)$/, "-$1");
  if (!cleaned && allowBlank) return 0;
  const parsed = Number(cleaned);
  if (!cleaned || !Number.isFinite(parsed) || parsed < 0) throw new Error(`Invalid ${label} amount: "${value}".`);
  return parsed;
}
function requiredColumn(headers: string[], aliases: string[], label: string) {
  const index = column(headers, aliases);
  if (index < 0) throw new Error(`Missing ${label} column. Found: ${headers.join(", ")}`);
  return index;
}
function parseRows(fileText: string, label: string, maxRows = 100000) {
  const rows = parseCsvRows(fileText, { maxBytes: 5 * 1024 * 1024, maxRows });
  if (rows.length < 2) throw new Error(`${label} CSV must contain a header and at least one data row.`);
  return rows;
}
function dateCell(value: string, label: string) {
  const date = parseStrictIsoDate(value);
  if (!date) throw new Error(`Invalid ${label} date: "${value}". Use YYYY-MM-DD or a valid timestamp.`);
  return date.toISOString().slice(0, 10);
}

export function parseHistoricalMeasurementCsvs(input: {
  ordersCsv: string;
  metaCsv: string;
  googleCsv: string;
}): HistoricalMeasurementData {
  const orderRows = parseRows(input.ordersCsv, "Shopify orders");
  const orderHeaders = orderRows[0];
  const idCol = requiredColumn(orderHeaders, ["Name", "Order", "Order ID", "ID"], "Shopify order ID");
  const dateCol = requiredColumn(orderHeaders, ["Created at", "Created At", "Date", "Processed at"], "Shopify order date");
  const totalCol = requiredColumn(orderHeaders, ["Total", "Total sales", "Net sales", "Current total"], "Shopify order total");
  const refundCol = column(orderHeaders, ["Refunded Amount", "Refunds", "Total refunded"]);
  const currencyCol = column(orderHeaders, ["Currency", "Presentment Currency", "Shop Currency"]);
  const countryCol = column(orderHeaders, ["Shipping Country", "Shipping Country Code", "Country"]);
  const provinceCol = column(orderHeaders, ["Shipping Province", "Shipping Province Code", "Province", "Region"]);
  const orders = new Map<string, { date: string; revenue: number; region: string }>();
  const currencies = new Set<string>();
  let duplicateOrders = 0;
  for (const row of orderRows.slice(1)) {
    const id = row[idCol]?.trim();
    if (!id) continue;
    const date = dateCell(row[dateCol] ?? "", "Shopify order");
    const gross = amount(row[totalCol] ?? "", "Shopify total");
    const refund = refundCol >= 0 ? amount(row[refundCol] ?? "", "Shopify refund", true) : 0;
    if (refund > gross) throw new Error(`Refund exceeds order total for ${id}.`);
    const currency = currencyCol >= 0 ? (row[currencyCol] ?? "").trim().toUpperCase() : "";
    if (currency) currencies.add(currency);
    const country = countryCol >= 0 ? (row[countryCol] ?? "").trim().toUpperCase() : "";
    const province = provinceCol >= 0 ? (row[provinceCol] ?? "").trim().toUpperCase() : "";
    const record = { date, revenue: Math.max(0, gross - refund), region: country && province ? `${country}-${province}` : "" };
    const existing = orders.get(id);
    if (existing) {
      if (existing.date !== record.date || Math.abs(existing.revenue - record.revenue) > 0.01) {
        throw new Error(`Conflicting duplicate order rows for ${id}. Export one row per order or ensure repeated order totals match.`);
      }
      duplicateOrders++;
      continue;
    }
    orders.set(id, record);
  }
  if (!orders.size) throw new Error("No valid Shopify orders were found.");
  if (currencies.size > 1) throw new Error("Shopify orders contain multiple currencies. Import one currency per dataset.");
  const currency = [...currencies][0] ?? "USD";
  const dailyOrderMap = new Map<string, ImportedDailyOrder>();
  for (const order of orders.values()) {
    const key = `${order.date}|${order.region}`;
    const current = dailyOrderMap.get(key);
    if (current) current.revenue += order.revenue;
    else dailyOrderMap.set(key, { ...order });
  }

  const spendRows: ImportedDailySpend[] = [];
  for (const [source, csv] of [["Meta", input.metaCsv], ["Google", input.googleCsv]] as const) {
    const rows = parseRows(csv, `${source} Ads`);
    const headers = rows[0];
    const dateCol = requiredColumn(headers, ["Day", "Date", "Date (Day)", "Reporting starts"], `${source} spend date`);
    const spendCol = requiredColumn(headers, ["Amount spent", "Amount Spent (USD)", "Cost", "Spend", "Amount"], `${source} spend`);
    const currencyCol = column(headers, ["Currency", "Currency Code", "Account Currency"]);
    for (const row of rows.slice(1)) {
      if (!row.some(Boolean)) continue;
      const date = dateCell(row[dateCol] ?? "", `${source} spend`);
      const spend = amount(row[spendCol] ?? "", `${source} spend`);
      const spendCurrency = currencyCol >= 0 ? (row[currencyCol] ?? "").trim().toUpperCase() : currency;
      if (spendCurrency && spendCurrency !== currency) {
        throw new Error(`${source} Ads currency ${spendCurrency} does not match Shopify currency ${currency}. Convert/export in the store currency before importing.`);
      }
      spendRows.push({ date, channel: source, spend });
    }
  }
  if (!spendRows.length) throw new Error("No Meta or Google spend rows were found.");
  const dailySpendMap = new Map<string, ImportedDailySpend>();
  for (const item of spendRows) {
    const key = `${item.date}|${item.channel}`;
    const current = dailySpendMap.get(key);
    if (current) current.spend += item.spend;
    else dailySpendMap.set(key, { ...item });
  }
  const allDates = [...orders.values()].map((item) => item.date);
  const spendDates = spendRows.map((item) => item.date);
  const startDate = [...allDates, ...spendDates].sort()[0];
  const endDate = [...allDates, ...spendDates].sort().at(-1)!;
  const orderSpan = (Date.parse(`${[...allDates].sort()[0]}T00:00:00Z`) - Date.parse(`${[...allDates].sort().at(-1)}T00:00:00Z`)) / 86400000;
  const orderDays = Math.abs(orderSpan);
  const warnings: string[] = [];
  if (orderDays < 330) warnings.push("Shopify order history covers less than 11 months; a 12-month MMM validation is not available.");
  if (duplicateOrders) warnings.push(`${duplicateOrders} repeated Shopify order row(s) were deduplicated by order ID.`);
  if (countryCol < 0 || provinceCol < 0) warnings.push("Shipping region columns are incomplete; this dataset cannot support geographic incrementality analysis.");
  if (refundCol < 0) warnings.push("No refund column was found; imported revenue may not be refund-adjusted.");
  return {
    currency, startDate, endDate, orderCount: orders.size, spendRowCount: spendRows.length,
    dailyOrders: [...dailyOrderMap.values()].sort((a, b) => a.date.localeCompare(b.date)),
    dailySpend: [...dailySpendMap.values()].sort((a, b) => a.date.localeCompare(b.date)),
    warnings,
  };
}
