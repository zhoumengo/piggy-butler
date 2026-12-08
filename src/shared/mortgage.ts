import { isValidMonth, shiftMonth } from "./date";
import type { LegInstallment, LoanLeg, MortgageCalculationResult, MortgageInstallment, MortgageMethodSummary,
  MortgagePayment, MortgagePlanInput, MortgagePrepaymentTiming, MortgageYear, PrepaymentComparison, PrepaymentSimulationResult,
  RepaymentMethod, ScheduledPrepayment } from "./types";

const rateDenominator = 1_200_000n; // annual milli-percent / 100,000 / 12
const legs = ["fund", "commercial"] as const;
export type PlanPrepayment = ScheduledPrepayment & { loanLeg: LoanLeg };
export interface MonthlyFundCredit {
  /** Defaults replaced by actual deposits already included in the starting balance. */
  recordedDefaultCents: number;
  contributedCents: number;
  withdrawnCents: number;
  /** Actual mortgage offsets with no corresponding debit in the account ledger. */
  reconciledOffsetCents?: number;
}
type FundContext = { monthlyContributionCents: number; initialBalanceCents: number; credits?: ReadonlyMap<string, MonthlyFundCredit> };
type LoanTerms = Pick<MortgagePlanInput, "loan_type" | "repayment_method" | "start_month" | "use_fund_balance_offset" |
  "fund_principal_cents" | "fund_rate_milli_pct" | "fund_term_months" |
  "commercial_principal_cents" | "commercial_rate_milli_pct" | "commercial_term_months">;

function integer(value: number, label: string, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new RangeError(label + "超出有效整数范围");
  return value;
}

function rounded(numerator: bigint, denominator: bigint): number {
  return integer(Number((numerator + denominator / 2n) / denominator), "金额");
}

export function formatRateMilliPct(milliPct: number): string {
  integer(milliPct, "年利率", 0, 30000);
  const decimal = String(milliPct % 1000).padStart(3, "0").replace(/0+$/, "");
  return Math.floor(milliPct / 1000) + (decimal ? "." + decimal : "") + "%";
}

export function parsePercentToMilliPct(text: string): number {
  const match = typeof text === "string" && /^(\d+)(?:\.(\d{1,3}))?%?$/.exec(text.trim());
  if (!match) throw new RangeError("请输入 0 至 30 的年利率，最多三位小数");
  return integer(Number(match[1] + (match[2] ?? "").padEnd(3, "0")), "年利率", 0, 30000);
}

export function formatMonthsAsYearsMonths(months: number): string {
  integer(months, "月数");
  if (!months) return "已还清";
  return [Math.floor(months / 12) ? Math.floor(months / 12) + " 年" : "", months % 12 ? months % 12 + " 个月" : ""]
    .filter(Boolean).join(" ");
}

export function monthDistance(start: string, end: string): number {
  if (!isValidMonth(start) || !isValidMonth(end)) throw new RangeError("请输入有效的月份（YYYY-MM）");
  return (Number(end.slice(0, 4)) - Number(start.slice(0, 4))) * 12 + Number(end.slice(5)) - Number(start.slice(5));
}

function paymentPeriod(timing: MortgagePrepaymentTiming, start?: string | null): number {
  if (timing.month === undefined) return integer(timing.afterPeriod ?? 0, "提前还款期数");
  if (!start) throw new RangeError("按月份提前还款须指定起贷月");
  const period = monthDistance(start, timing.month) + 1;
  if (period < 1 || (timing.afterPeriod !== undefined && timing.afterPeriod !== period)) throw new RangeError("提前还款月份与期数不符");
  return period;
}

interface LegTerms {
  principalCents: number;
  rateMilliPct: number;
  termMonths: number;
  method: RepaymentMethod;
  startMonth?: string | null;
  prepayments?: readonly ScheduledPrepayment[];
}

function checkLeg(terms: LegTerms) {
  integer(terms.principalCents, "贷款本金", 1);
  integer(terms.rateMilliPct, "贷款年利率", 0, 30000);
  if (terms.method !== "equal_installment" && terms.method !== "equal_principal") throw new RangeError("请选择有效还款方式");
  const maxMonths = terms.startMonth === undefined || terms.startMonth === null ? 9999 * 12 : monthDistance(terms.startMonth, "9999-12") + 1;
  integer(terms.termMonths, "贷款期数", 1, maxMonths);
}

/** The annuity is rounded once to cents. Integer powers also resolve exact half-cent ties. */
function installment(principal: number, rate: bigint, months: number): number {
  const growth = (rateDenominator + rate) ** BigInt(months);
  return rounded(BigInt(principal) * rate * growth, rateDenominator * (growth - rateDenominator ** BigInt(months)));
}

function buildLeg(terms: LegTerms, hypothetical: boolean) {
  checkLeg(terms);
  const { principalCents, termMonths, method, startMonth } = terms;
  const rate = BigInt(terms.rateMilliPct);
  const byPeriod = new Map<number, ScheduledPrepayment[]>();
  for (const event of terms.prepayments ?? []) {
    integer(event.amountCents, "提前还款金额", 1);
    if (event.strategy !== "shorten_term" && event.strategy !== "reduce_payment") throw new RangeError("请选择提前还款策略");
    const period = paymentPeriod(event, startMonth);
    const group = byPeriod.get(period) ?? [];
    group.push(event);
    byPeriod.set(period, group);
  }
  let balance = principalCents;
  let maturity = termMonths;
  let segmentStart = 0;
  let segmentPrincipal = balance;
  const fixedInstallment = method === "equal_installment" && rate > 0n;
  let payment = fixedInstallment ? installment(balance, rate, maturity) : 0;
  let shortened = false;

  function regularPrincipal(period: number, remaining: number, interest: number): number {
    if (period === maturity) return remaining;
    // A recast preserves its due date even when rounding would exhaust the final cent early.
    const limit = shortened ? remaining : remaining - 1;
    if (fixedInstallment) return Math.min(limit, Math.max(0, payment - interest));
    // Distribute fractional cents over the term, including for zero-interest loans.
    const elapsed = BigInt(period - segmentStart);
    const base = BigInt(segmentPrincipal);
    const count = BigInt(maturity - segmentStart);
    return Math.min(limit, rounded(base * elapsed, count) - rounded(base * (elapsed - 1n), count));
  }
  const interestOn = (remaining: number) => rounded(BigInt(remaining) * rate, rateDenominator);

  function applyPrepayments(period: number): number {
    const before = balance;
    for (const event of byPeriod.get(period) ?? []) {
      if (!hypothetical && event.amountCents > balance) throw new RangeError("提前还款金额超过该笔贷款的剩余本金");
      if (!balance) break;
      // A later recast must use the maturity left by an earlier term reduction.
      if (event.strategy === "reduce_payment" && shortened) {
        let remaining = balance;
        let end = period;
        while (remaining > 0) {
          end++;
          remaining -= regularPrincipal(end, remaining, interestOn(remaining));
        }
        maturity = end;
      }
      balance -= Math.min(balance, event.amountCents);
      shortened = event.strategy === "shorten_term";
      if (!shortened && balance > 0) {
        segmentStart = period;
        segmentPrincipal = balance;
        if (fixedInstallment) payment = installment(balance, rate, maturity - period);
      }
    }
    byPeriod.delete(period);
    return before - balance;
  }

  const opening = applyPrepayments(0);
  const rows: LegInstallment[] = [];
  for (let period = 1; balance > 0; period++) {
    const interest = interestOn(balance);
    const principal = regularPrincipal(period, balance, interest);
    balance -= principal;
    const prepaid = applyPrepayments(period);
    rows.push({ period, month: startMonth ? shiftMonth(startMonth, period - 1) : null, payment_cents: integer(principal + interest, "月供"),
      principal_cents: principal, interest_cents: interest, prepayment_cents: prepaid, remaining_principal_cents: balance });
  }
  if (!hypothetical && byPeriod.size) throw new RangeError("提前还款期数超出该笔贷款的还款期限");
  return { rows, opening };
}

export function calculateLegSchedule(terms: LegTerms): LegInstallment[] {
  return buildLeg(terms, false).rows;
}

function schedules(plan: LoanTerms, method: RepaymentMethod, events: readonly PlanPrepayment[], hypothetical = false) {
  if (!["fund", "commercial", "combo"].includes(plan.loan_type)) throw new RangeError("请选择有效贷款类型");
  if (events.some((e) => !legs.includes(e.loanLeg))) throw new RangeError("请选择有效贷款分项");
  function leg(key: LoanLeg) {
    const principalCents = plan[`${key}_principal_cents`] ?? 0;
    const termMonths = plan[`${key}_term_months`] ?? 0;
    const rateMilliPct = integer(plan[`${key}_rate_milli_pct`] ?? 0, "贷款年利率", 0, 30000);
    const prepayments = events.filter((e) => e.loanLeg === key);
    if (plan.loan_type !== "combo" && plan.loan_type !== key) {
      if (principalCents !== 0 || termMonths !== 0 || prepayments.length) throw new RangeError("贷款类型与分项本金、期数或提前还款不符");
      return { rows: [], opening: 0 };
    }
    return buildLeg({ principalCents, rateMilliPct, termMonths, method, startMonth: plan.start_month, prepayments }, hypothetical);
  }
  return { fund: leg("fund"), commercial: leg("commercial") };
}

type Schedules = ReturnType<typeof schedules>;
function paymentAt(s: Schedules, index: number): number {
  return integer((s.fund.rows[index]?.payment_cents ?? 0) + (s.commercial.rows[index]?.payment_cents ?? 0), "组合月供");
}
function summary(s: Schedules, totalPrincipalCents: number): MortgageMethodSummary {
  const totalMonths = Math.max(s.fund.rows.length, s.commercial.rows.length);
  const totalInterestCents = integer(legs.reduce((sum, leg) => s[leg].rows.reduce((n, r) => n + r.interest_cents, sum), 0), "总利息");
  return { totalMonths, totalPrincipalCents, totalInterestCents, totalPaymentCents: integer(totalPrincipalCents + totalInterestCents, "还款总额"),
    firstMonthPaymentCents: paymentAt(s, 0), lastMonthPaymentCents: paymentAt(s, totalMonths - 1) };
}
function principalOf(plan: LoanTerms): number {
  return integer((plan.fund_principal_cents ?? 0) + (plan.commercial_principal_cents ?? 0), "总本金");
}

export function monthlyFundOffset(payment: number, monthly: number, balance: number, useBalance: boolean, credit?: MonthlyFundCredit) {
  const expected = monthly - (credit?.recordedDefaultCents ?? 0);
  const netPosted = (credit?.contributedCents ?? 0) - (credit?.withdrawnCents ?? 0);
  const reconciled = credit?.reconciledOffsetCents ?? 0;
  // Reconciled offsets use posted contributions first. Only their uncovered part consumes a projected deposit.
  // Real account debits are already reflected in the balance.
  const usedFromExpected = Math.max(0, reconciled - Math.max(0, netPosted));
  const incoming = Math.max(0, expected - usedFromExpected);
  // All household mortgages share the same monthly allowance, even when the debit came from a different account.
  const allowance = BigInt(expected) + BigInt(netPosted) - BigInt(reconciled);
  const eligible = allowance >= BigInt(payment) ? payment : Math.max(0, Number(allowance));
  const target = useBalance ? payment : eligible;
  const fromIncoming = Math.min(target, incoming);
  const fromBalance = Math.min(target - fromIncoming, balance);
  return { offset: fromIncoming + fromBalance, balance: integer(balance - fromBalance + (incoming - fromIncoming), "公积金余额"),
    coveredByContribution: eligible === payment && fromIncoming + fromBalance === payment };
}

export function calculateMortgagePlan(plan: LoanTerms, context: FundContext, events: readonly PlanPrepayment[] = [],
  history?: { payments: readonly MortgagePayment[]; nextMonth: string | null }): MortgageCalculationResult {
  const contribution = integer(context.monthlyContributionCents, "月缴存额");
  let balance = integer(context.initialBalanceCents, "公积金余额");
  const selected = schedules(plan, plan.repayment_method, events);
  const base = summary(selected, principalOf(plan));
  const other = plan.repayment_method === "equal_installment" ? "equal_principal" : "equal_installment";
  const alternative = summary(schedules(plan, other, events, true), base.totalPrincipalCents);
  const opening = selected.fund.opening + selected.commercial.opening;
  const monthlySchedule: MortgageInstallment[] = [];
  const yearlySchedule: MortgageYear[] = [];
  let firstCashPeriod = base.totalMonths;
  let contributionCoversAll = true;
  for (let i = 0; i < base.totalMonths; i++) {
    const fund = selected.fund.rows[i] ?? null;
    const commercial = selected.commercial.rows[i] ?? null;
    const total = paymentAt(selected, i);
    const paid = history?.payments[i];
    const month = paid?.month ?? (history?.nextMonth ? shiftMonth(history.nextMonth, i - history.payments.length)
      : fund?.month ?? commercial?.month ?? null);
    if (fund) fund.month = month;
    if (commercial) commercial.month = month;
    const projection = paid ? undefined : monthlyFundOffset(total, contribution, balance, plan.use_fund_balance_offset ?? false,
      month ? context.credits?.get(month) : undefined);
    const offset = paid?.fund_offset_cents ?? projection!.offset;
    const cash = total - offset;
    if (projection) balance = projection.balance;
    if (cash > 0) firstCashPeriod = Math.min(firstCashPeriod, i);
    if (projection ? !projection.coveredByContribution : total > contribution || cash > 0) contributionCoversAll = false;
    const row = { period: i + 1, month, fund, commercial,
      payment_cents: total, principal_cents: (fund?.principal_cents ?? 0) + (commercial?.principal_cents ?? 0),
      interest_cents: (fund?.interest_cents ?? 0) + (commercial?.interest_cents ?? 0),
      prepayment_cents: (fund?.prepayment_cents ?? 0) + (commercial?.prepayment_cents ?? 0),
      remaining_principal_cents: (fund?.remaining_principal_cents ?? 0) + (commercial?.remaining_principal_cents ?? 0),
      fund_offset_cents: offset, cash_paid_cents: cash, fund_balance_cents: paid ? null : balance };
    monthlySchedule.push(row);
    if (i % 12 === 0) yearlySchedule.push({ year: yearlySchedule.length + 1, principal_cents: 0, interest_cents: 0,
      payment_cents: 0, prepayment_cents: i === 0 ? opening : 0, fund_offset_cents: 0, cash_paid_cents: 0, remaining_principal_cents: 0 });
    const year = yearlySchedule[yearlySchedule.length - 1]!;
    for (const key of ["principal_cents", "interest_cents", "payment_cents", "prepayment_cents", "fund_offset_cents", "cash_paid_cents"] as const) year[key] += row[key];
    year.remaining_principal_cents = row.remaining_principal_cents;
  }
  if (!base.totalMonths && opening) yearlySchedule.push({ year: 1, principal_cents: 0, interest_cents: 0, payment_cents: 0,
    prepayment_cents: opening, fund_offset_cents: 0, cash_paid_cents: 0, remaining_principal_cents: 0 });
  return { ...base, openingPrepaymentCents: opening, monthlySchedule, yearlySchedule,
    firstMonthFundOffsetCents: monthlySchedule[0]?.fund_offset_cents ?? 0, firstMonthCashCents: monthlySchedule[0]?.cash_paid_cents ?? 0,
    fundFullCoverageMonths: contributionCoversAll ? null : firstCashPeriod,
    compareMethods: { equal_installment: plan.repayment_method === "equal_installment" ? base : alternative,
      equal_principal: plan.repayment_method === "equal_principal" ? base : alternative } };
}

export function simulatePrepayment(plan: LoanTerms, params: MortgagePrepaymentTiming & { loanLeg: LoanLeg; amountCents: number },
  existing: readonly PlanPrepayment[] = [], insertionIndex = existing.length): PrepaymentSimulationResult {
  const period = paymentPeriod(params, plan.start_month);
  integer(insertionIndex, "提前还款登记顺序", 0, existing.length);
  const before = schedules(plan, plan.repayment_method, existing);
  if (!legs.includes(params.loanLeg)) throw new RangeError("请选择有效贷款分项");
  const selected = before[params.loanLeg];
  const remaining = period === 0 ? (plan[`${params.loanLeg}_principal_cents`] ?? 0) - selected.opening
    : selected.rows[period - 1]?.remaining_principal_cents ?? 0;
  if (integer(params.amountCents, "提前还款金额", 1) > remaining) throw new RangeError("提前还款金额超过该笔贷款的剩余本金");
  const base = summary(before, principalOf(plan));
  function compare(strategy: ScheduledPrepayment["strategy"]): PrepaymentComparison {
    const events = [...existing];
    events.splice(insertionIndex, 0, { ...params, afterPeriod: period, strategy });
    const next = schedules(plan, plan.repayment_method, events, true);
    const result = summary(next, base.totalPrincipalCents);
    const beforePayment = paymentAt(before, period);
    const afterPayment = paymentAt(next, period);
    return { remainingMonthsBefore: base.totalMonths - period, remainingMonthsAfter: result.totalMonths - period,
      legRemainingMonthsBefore: selected.rows.length - period, legRemainingMonthsAfter: next[params.loanLeg].rows.length - period,
      savedMonths: base.totalMonths - result.totalMonths, savedInterestCents: base.totalInterestCents - result.totalInterestCents,
      monthlyPaymentBeforeCents: beforePayment, monthlyPaymentAfterCents: afterPayment, monthlyReductionCents: beforePayment - afterPayment };
  }
  return { afterPeriod: period, loanLeg: params.loanLeg, amountCents: params.amountCents,
    shorten_term: compare("shorten_term"), reduce_payment: compare("reduce_payment") };
}
