import { formatCents } from "../shared/money";
import type { LoanLeg, LoanType, PrepaymentStrategy, RepaymentMethod } from "../shared/types";

export const loanNames: Record<LoanType, string> = { fund: "纯公积金贷", commercial: "纯商贷", combo: "组合贷" };
export const legNames: Record<LoanLeg, string> = { fund: "公积金贷", commercial: "商业贷款" };
export const methodNames: Record<RepaymentMethod, string> = { equal_installment: "等额本息", equal_principal: "等额本金" };
export const strategyNames: Record<PrepaymentStrategy, string> = { shorten_term: "缩短年限", reduce_payment: "降低月供" };
export const legs = ["fund", "commercial"] as const;
export const methods = ["equal_installment", "equal_principal"] as const;

export function money(cents: number) {
  const [whole, fraction] = formatCents(cents).split(".");
  return "¥" + whole!.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + "." + fraction;
}

// A cent is the sixth decimal place in 万元. Keep the digits intact through unit switches and edits.
export function readAmount(text: string, unit: "元" | "万元" = "元"): number | null {
  const digits = unit === "元" ? 2 : 6;
  const match = /^(\d+)(?:\.(\d*))?$/.exec(text.trim());
  if (!match || (match[2]?.length ?? 0) > digits) return null;
  const cents = Number(match[1] + (match[2] ?? "").padEnd(digits, "0"));
  return Number.isSafeInteger(cents) ? cents : null;
}

export function inWan(cents: number) {
  const digits = String(cents).padStart(7, "0");
  const fraction = digits.slice(-6).replace(/0+$/, "");
  return digits.slice(0, -6) + (fraction ? "." + fraction : "");
}

const percent = new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 1 });
export function ratioLabel(ratio: number | null) { return ratio === null ? "—" : percent.format(ratio); }
