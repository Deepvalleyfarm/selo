/** Money as text, pure (no imports): kwacha "K12.50"; other currencies "MWK 1,500.00", "UGX 5,000". Same as formatMoney. */
export function moneyText(minor: number, currency = "ZMW"): string {
  if (currency === "ZMW") return `K${(minor / 100).toLocaleString("en-ZM", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  let digits = 2;
  try { digits = new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2; } catch { /* unknown code */ }
  return `${currency} ${(minor / 10 ** digits).toLocaleString("en", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}
