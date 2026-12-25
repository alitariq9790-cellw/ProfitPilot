export function getTikTokPageCount(totalNumber: number, pageSize = 1000, maxPages = 100): number {
  if (!Number.isInteger(totalNumber) || totalNumber < 0 ||
      !Number.isInteger(pageSize) || pageSize < 1 ||
      !Number.isInteger(maxPages) || maxPages < 1) {
    throw new Error("TikTok report pagination metadata is invalid.");
  }
  const pages = Math.max(1, Math.ceil(totalNumber / pageSize));
  if (pages > maxPages) throw new Error(\`TikTok report exceeds the \${maxPages}-page safety limit; narrow the reporting range before retrying.\`);
  return pages;
}

export function isValidDailyAdSpendRecord(record: {
  campaignId?: unknown; date?: unknown; amount?: unknown; currency?: unknown;
}): boolean {
  if (typeof record.campaignId !== "string" || !record.campaignId.trim() ||
      typeof record.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(record.date) ||
      !Number.isFinite(new Date(record.date + "T00:00:00.000Z").getTime()) ||
      new Date(record.date + "T00:00:00.000Z").toISOString().slice(0, 10) !== record.date ||
      typeof record.amount !== "number" || !Number.isFinite(record.amount) || record.amount < 0 ||
      typeof record.currency !== "string" || !/^[A-Z]{3}$/.test(record.currency)) return false;
  return true;
}
