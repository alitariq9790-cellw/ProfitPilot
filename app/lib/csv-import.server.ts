export function parseCsvRows(text: string, options: { maxBytes?: number; maxRows?: number } = {}): string[][] {
  const maxBytes = options.maxBytes ?? 5 * 1024 * 1024;
  const maxRows = options.maxRows ?? 5000;
  if (new TextEncoder().encode(text).byteLength > maxBytes) throw new Error("CSV file exceeds the 5 MB import limit.");
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"' && quoted && text[i + 1] === '"') { cell += '"'; i++; }
    else if (ch === '"') {
      if (quoted) quoted = false;
      else if (cell.length === 0) quoted = true;
      else throw new Error("CSV contains a quote in an unquoted field.");
    } else if (ch === "," && !quoted) { row.push(cell.trim()); cell = ""; }
    else if ((ch === "\n" || ch === "\r") && !quoted) {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell.trim()); cell = "";
      if (row.some(Boolean)) rows.push(row);
      if (rows.length > maxRows) throw new Error("CSV exceeds the maximum row limit.");
      row = [];
    } else cell += ch;
  }
  if (quoted) throw new Error("CSV contains an unterminated quoted field.");
  row.push(cell.trim());
  if (row.some(Boolean)) rows.push(row);
  if (rows.length > maxRows) throw new Error("CSV exceeds the maximum row limit.");
  return rows;
}

export function parseStrictIsoDate(value: string): Date | null {
  const input = value.trim();
  if (!input) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(input);
  if (match) {
    const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
    return date;
  }
  const date = new Date(input);
  return Number.isNaN(date.getTime()) ? null : date;
}
