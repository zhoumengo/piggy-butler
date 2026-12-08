/** Parse a positive yuan amount from the entry field, keeping decimal digits exact. */
export function parseYuanToCents(input: string): number {
  if (typeof input !== "string" || !/^\d+(?:\.\d{1,2})?$/.test(input)) {
    throw new RangeError("请输入正数金额，最多保留两位小数");
  }
  const [yuan, fraction = ""] = input.split(".");
  const cents = Number(yuan + fraction.padEnd(2, "0"));
  if (!Number.isSafeInteger(cents) || cents <= 0) {
    throw new RangeError("金额必须大于零且在可精确表示的范围内");
  }
  return cents;
}

/** Balances can be zero or negative even though individual entries must be positive. */
export function formatCents(cents: number): string {
  if (!Number.isSafeInteger(cents)) throw new RangeError("金额必须是安全整数分");
  const digits = String(Math.abs(cents)).padStart(3, "0");
  return (cents < 0 ? "-" : "") + digits.slice(0, -2) + "." + digits.slice(-2);
}

export function formatYuan(cents: number): string {
  return formatCents(cents) + " 元";
}

/** A difference may be zero or signed, unlike an expense. Parse the decimal digits before applying its sign. */
export function parseDifferenceCents(input: string): number {
  if (!/^[+-]?\d+(?:\.\d{1,2})?$/.test(input)) throw new RangeError("差价支持正负数，最多保留两位小数");
  const digits = input.replace(/^[+-]/, "");
  if (/^0+(?:\.0+)?$/.test(digits)) return 0;
  return (input.startsWith("-") ? -1 : 1) * parseYuanToCents(digits);
}

export function signedDifference(cents: number): string {
  return (cents > 0 ? "+" : "") + formatCents(cents);
}

export function commuteFare(defaultCents: number, field: "total" | "difference", value: string) {
  const total = field === "total" ? parseYuanToCents(value) : defaultCents + parseDifferenceCents(value);
  if (!Number.isSafeInteger(total) || total <= 0) throw new RangeError("实付总金额必须大于零且在可精确表示的范围内");
  return { total, difference: total - defaultCents };
}

export function commuteAdjustmentNote(slot: string, defaultTag: string, defaultCents: number, tag: string, cents: number): string {
  return `${slot} · 原默认：${defaultTag} ¥${formatCents(defaultCents)} → ${tag} ¥${formatCents(cents)}（差价 ${signedDifference(cents - defaultCents)} 元）`;
}
