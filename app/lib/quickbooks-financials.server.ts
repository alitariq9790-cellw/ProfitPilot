export type QuickBooksAccountInput = {
  Id?: unknown; Name?: unknown; AccountType?: unknown; AccountSubType?: unknown;
  Active?: unknown; CurrencyRef?: { value?: unknown } | null; CurrentBalance?: unknown;
};
export type NormalizedQuickBooksAccount = {
  id: string; name: string; type: string; subtype: string; active: boolean;
  currency: string; currentBalance: number | null; reportingClass: string;
};
const ACCOUNT_CLASS: Record<string,string> = {
  Bank:"cash", AccountsReceivable:"receivables", OtherCurrentAsset:"current_assets",
  FixedAsset:"fixed_assets", OtherAsset:"other_assets", AccountsPayable:"payables",
  CreditCard:"credit_cards", OtherCurrentLiability:"current_liabilities",
  LongTermLiability:"long_term_liabilities", Equity:"equity", Income:"revenue",
  OtherIncome:"other_income", CostOfGoodsSold:"cost_of_goods_sold", Expense:"operating_expenses",
  OtherExpense:"other_expenses",
};
export function normalizeQuickBooksAccount(input: QuickBooksAccountInput, fallbackCurrency = "USD"): NormalizedQuickBooksAccount | null {
  const id = String(input.Id ?? "").trim();
  const name = String(input.Name ?? "").trim();
  if (!id || !name) return null;
  const type = String(input.AccountType ?? "").trim().slice(0,80);
  const subtype = String(input.AccountSubType ?? "").trim().slice(0,80);
  const rawCurrency = String(input.CurrencyRef?.value ?? fallbackCurrency).trim().toUpperCase();
  const rawBalance = input.CurrentBalance;
  const parsedBalance = rawBalance === null || rawBalance === undefined || rawBalance === "" ? null : Number(rawBalance);
  return {
    id, name: name.slice(0,120), type, subtype, active: input.Active !== false,
    currency: /^[A-Z]{3}$/.test(rawCurrency) ? rawCurrency : fallbackCurrency,
    currentBalance: parsedBalance !== null && Number.isFinite(parsedBalance) ? parsedBalance : null,
    reportingClass: ACCOUNT_CLASS[type] || "unclassified",
  };
}
export function summarizeQuickBooksAccounts(accounts: NormalizedQuickBooksAccount[]) {
  const counts: Record<string,number> = {};
  const balances: Record<string,{currency:string; total:number; accounts:number}> = {};
  for (const account of accounts) {
    counts[account.reportingClass] = (counts[account.reportingClass] || 0) + 1;
    if (account.currentBalance === null) continue;
    const key = account.reportingClass + ":" + account.currency;
    const current = balances[key] || { currency: account.currency, total: 0, accounts: 0 };
    current.total += account.currentBalance;
    current.accounts++;
    balances[key] = current;
  }
  return { counts, balances };
}
