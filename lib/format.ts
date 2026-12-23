export function shortAddr(addr?: string | null, head = 4, tail = 4) {
  if (!addr) return "-";
  if (addr.length <= head + tail + 3) return addr;
  return `${addr.slice(0, head)}...${addr.slice(-tail)}`;
}

export function baseToUi(baseAmount: string | bigint | number | null | undefined, decimals: number): string {
  if (baseAmount == null) return "0";
  const big = typeof baseAmount === "bigint" ? baseAmount : BigInt(baseAmount.toString());
  const scale = BigInt(10 ** decimals);
  const intPart = big / scale;
  const fracPart = (big % scale).toString().padStart(decimals, "0");
  const trimmed = fracPart.replace(/(0+)$/, "");
  if (trimmed.length === 0) return intPart.toString();
  return `${intPart}.${trimmed}`;
}

export function usd(amount: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 }).format(amount);
}

export function pct(value: number | null | undefined) {
  if (value == null) return "-";
  return `${(value * 100).toFixed(2)}%`;
}

export function formatApr(apr: number | null | undefined) {
  if (apr == null) return "-";
  return `${(apr * 100).toFixed(2)}% APR`;
}