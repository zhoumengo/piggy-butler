import { useCallback, useMemo, useState } from "react";
import { Calculator } from "lucide-react";
import { isValidMonth, localDate } from "../../shared/date";
import { calculateMortgagePlan, formatMonthsAsYearsMonths, monthlyFundOffset, parsePercentToMilliPct } from "../../shared/mortgage";
import { mortgageRatePresets } from "../../shared/presets";
import type { ActiveMortgageOverview, HouseholdPressureContext, LoanLeg, LoanType, MortgagePlan, RepaymentMethod } from "../../shared/types";
import { FormDialog, LoadState, useLedgerData } from "../ledgerUi";
import { inWan, legNames, legs, loanNames, methodNames, methods, money, readAmount } from "../mortgageUi";

const termPresets = [10, 15, 20, 25, 30];
const rateText = (n: number) => (n / 1000).toFixed(n % 10 ? 3 : 2);
type LegDraft = { rate: string; years: string; months: number };

function initialLeg(leg: LoanLeg, plan?: MortgagePlan): LegDraft {
  const months = plan?.[`${leg}_term_months`] || 360;
  const defaultRate = mortgageRatePresets.find((p) => p.id === (leg === "fund" ? "fund_first_long" : "commercial_first"))!;
  const rate = plan?.[`${leg}_term_months`] ? plan[`${leg}_rate_milli_pct`] : defaultRate.rate_milli_pct;
  return { rate: rateText(rate), years: String(Math.floor(months / 12)), months: months % 12 };
}

function LegFields({ leg, draft, onChange, amount, onAmount }: {
  leg: LoanLeg; draft: LegDraft; onChange(patch: Partial<LegDraft>): void; amount: string; onAmount?(value: string): void;
}) {
  const short = Number(draft.years) * 12 + draft.months <= 60;
  const rates = mortgageRatePresets.filter((p) => leg === "fund"
    ? p.id.startsWith("fund_") && p.id.endsWith(short ? "_short" : "_long") : !p.id.startsWith("fund_"));
  return <fieldset className="mortgage-leg">
    <legend>{legNames[leg]}</legend>
    <label className="field">{leg === "fund" ? "公积金贷款额（万元）" : "商业贷款额（万元）"}
      <input inputMode="decimal" readOnly={!onAmount} value={amount} onChange={(e) => onAmount?.(e.target.value)} /></label>
    <label className="field">年利率（%）<input inputMode="decimal" value={draft.rate} onChange={(e) => onChange({ rate: e.target.value })} /></label>
    <div className="pills" aria-label={legNames[leg] + " 2026 参考利率"}><span className="chart-caption">2026 参考利率</span>{rates.map((r) => <button type="button" className="pill" key={r.id}
      title={r.name} aria-pressed={Number(draft.rate) === r.rate_milli_pct / 1000} onClick={() => onChange({ rate: rateText(r.rate_milli_pct) })}>
      {r.id === "lpr_long" ? "LPR" : r.name.split(" · ")[0]!.replace(/^(首套|二套)商贷/, "商贷$1")} {rateText(r.rate_milli_pct)}%</button>)}</div>
    <div className="form-grid"><label className="field">贷款年数<input type="number" min="0" step="1" value={draft.years}
      onChange={(e) => onChange({ years: e.target.value })} /></label>
      <label className="field">另加月数<select value={draft.months} onChange={(e) => onChange({ months: Number(e.target.value) })}>
        {Array.from({ length: 12 }, (_, i) => <option key={i} value={i}>{i} 个月</option>)}</select></label></div>
  </fieldset>;
}

export function MortgagePlanModal({ view, mode, pressure, revision, onRetry, onClose, onSave, stale }: {
  view?: ActiveMortgageOverview; mode: "plan" | "active"; pressure: HouseholdPressureContext; stale: boolean;
  revision: number; onRetry(): void; onClose(): void; onSave(plan: MortgagePlan): void;
}) {
  const original = view?.plan;
  const locked = Boolean(view?.payments.length || view?.prepayments.length);
  const [name, setName] = useState(original?.name ?? "");
  const [price, setPrice] = useState(original ? inWan(original.house_price_cents) : "");
  const [manualDown, setManualDown] = useState(original ? inWan(original.down_payment_cents) : "");
  const [ratio, setRatio] = useState<number | null>(original ? null : 30);
  const [loanType, setLoanType] = useState<LoanType>(original?.loan_type ?? "fund");
  const [split, setSplit] = useState<{ leg: LoanLeg; value: string }>({ leg: "fund", value: original ? inWan(original.fund_principal_cents) : "" });
  const [terms, setTerms] = useState(() => ({ fund: initialLeg("fund", original), commercial: initialLeg("commercial", original) }));
  const [method, setMethod] = useState<RepaymentMethod>(original?.repayment_method ?? "equal_installment");
  const [start, setStart] = useState(original?.start_month ?? localDate().slice(0, 7));
  const [useBalance, setUseBalance] = useState(original?.use_fund_balance_offset ?? false);
  const [note, setNote] = useState(original?.note ?? "");
  const priceCents = readAmount(price, "万元");
  const down = ratio === null ? readAmount(manualDown, "万元")
    : priceCents === null ? null : Number((BigInt(priceCents) * BigInt(ratio) + 50n) / 100n);
  // Earlier loans can contain contractual principals without a recorded purchase price.
  const samePurchase = original && priceCents === original.house_price_cents && down === original.down_payment_cents;
  const total = samePurchase ? original.fund_principal_cents + original.commercial_principal_cents
    : priceCents !== null && down !== null ? priceCents - down : null;
  const entered = readAmount(split.value, "万元");
  function legAmount(leg: LoanLeg) {
    if (loanType !== "combo") return total !== null && total >= 0 ? inWan(total) : "";
    if (leg === split.leg) return split.value;
    return total !== null && entered !== null && total >= entered ? inWan(total - entered) : "";
  }
  const fundCents = loanType === "commercial" ? 0 : readAmount(legAmount("fund"), "万元");
  const commercialCents = loanType === "fund" ? 0 : readAmount(legAmount("commercial"), "万元");
  const startMonth = mode === "plan" ? original?.start_month ?? null : start;
  let creditMonth = mode === "active" ? startMonth : null;
  if (locked) creditMonth = view?.payments.length ? null : view?.nextDueMonth ?? null;
  const credit = useLedgerData(useCallback(() => creditMonth && isValidMonth(creditMonth)
    ? window.ledgerApi.mortgage.getFundCredit(creditMonth) : Promise.resolve(null), [creditMonth, revision]));
  const waitingForCredit = Boolean(creditMonth && (credit.loading || credit.error));
  const preview = useMemo(() => {
    try {
      if (total === null || total <= 0) throw new Error("请填写房屋总价，以及低于总价的首付金额");
      if (fundCents === null || commercialCents === null || (loanType === "combo" && (!fundCents || !commercialCents)))
        throw new Error("请填写组合贷中的一个分项金额，两项均须大于零且合计等于贷款总额");
      if (startMonth !== null && !isValidMonth(startMonth)) throw new Error("请选择首次还款月份");
      function months(leg: LoanLeg) {
        if (loanType !== "combo" && loanType !== leg) return 0;
        if (!/^\d+$/.test(terms[leg].years)) throw new Error("贷款年数请填非负整数，可另外指定月数");
        return Number(terms[leg].years) * 12 + terms[leg].months;
      }
      function rate(leg: LoanLeg) {
        if (loanType !== "combo" && loanType !== leg) return original?.loan_type === loanType ? original[`${leg}_rate_milli_pct`] : 0;
        return parsePercentToMilliPct(terms[leg].rate);
      }
      const input = { loan_type: loanType, repayment_method: method, start_month: startMonth, use_fund_balance_offset: useBalance,
        fund_principal_cents: fundCents, commercial_principal_cents: commercialCents, fund_rate_milli_pct: rate("fund"),
        commercial_rate_milli_pct: rate("commercial"), fund_term_months: months("fund"), commercial_term_months: months("commercial") };
      const context = { monthlyContributionCents: pressure.monthlyContributionCents, initialBalanceCents: pressure.totalFundBalanceCents,
        credits: creditMonth && credit.data ? new Map([[creditMonth, credit.data]]) : undefined };
      let result = locked && view ? view.calculation : calculateMortgagePlan(input, context);
      // With lump sums but no installments, the first payment is already repriced. Only its funding split is editable.
      if (locked && creditMonth) {
        const { offset } = monthlyFundOffset(result.firstMonthPaymentCents, context.monthlyContributionCents,
          context.initialBalanceCents, useBalance, credit.data ?? undefined);
        result = { ...result, firstMonthCashCents: result.firstMonthPaymentCents - offset };
      }
      return { input, result };
    } catch (e) { return { error: e instanceof Error ? e.message : "请检查贷款参数" }; }
  }, [total, fundCents, commercialCents, loanType, method, startMonth, useBalance, terms, pressure, original, creditMonth, credit.data, locked, view]);
  const title = mode === "plan" ? (original ? "编辑买房方案" : "新建买房方案") : (original ? "编辑房贷" : "录入在还房贷");
  return <FormDialog wide title={title} submitLabel={mode === "plan" ? "保存方案" : "保存房贷"} onClose={onClose}
    submitDisabled={stale || waitingForCredit || !preview.result} onSubmit={async () => {
      if (!name.trim()) throw new Error("请填写方案名称");
      if (!preview.input || priceCents === null || down === null) throw new Error(preview.error ?? "请补全贷款参数");
      onSave(await window.ledgerApi.mortgage.savePlan({ ...preview.input, mode: original?.mode ?? mode, name: name.trim(),
        house_price_cents: priceCents, down_payment_cents: down, note }, original?.id));
    }}>
    <label className="field">方案名称<input placeholder="例如：滨江两居" value={name} onChange={(e) => setName(e.target.value)} /></label>
    {locked && <p className="helper-text">这笔房贷已有还款记录，贷款条件已锁定。仍可修改名称、月冲选项和备注。</p>}
    <fieldset disabled={locked} className="mortgage-form-section">
      <div className="form-grid"><label className="field">房屋总价（万元）<input inputMode="decimal" placeholder="例如：200" value={price}
        onChange={(e) => setPrice(e.target.value)} /></label>
        <label className="field">首付金额（万元）<input inputMode="decimal" value={ratio === null ? manualDown : down === null ? "" : inWan(down)}
          onChange={(e) => { setRatio(null); setManualDown(e.target.value); }} /></label></div>
      <div className="mortgage-preset-row"><span>首付比例</span>{[15, 20, 30, 40].map((n) => <button type="button" className="pill" key={n}
        aria-pressed={ratio === n} onClick={() => setRatio(n)}>{n}%</button>)}</div>
      <div className="mortgage-total"><span>贷款总额（万元）</span><output>{total !== null && total >= 0 ? inWan(total) : "—"}</output></div>
      <div className="segmented" role="group" aria-label="贷款类型">{(["fund", "commercial", "combo"] as const).map((key) =>
        <button key={key} type="button" aria-pressed={key === loanType} onClick={() => setLoanType(key)}>{loanNames[key]}</button>)}</div>
      <div className="mortgage-preset-row"><span>贷款期限</span>{termPresets.map((years) => <button type="button" className="pill" key={years}
        aria-pressed={legs.filter((leg) => loanType === "combo" || loanType === leg).every((leg) => Number(terms[leg].years) === years && !terms[leg].months)}
        onClick={() => setTerms({ fund: { ...terms.fund, years: String(years), months: 0 }, commercial: { ...terms.commercial, years: String(years), months: 0 } })}>
        {years}年</button>)}</div>
      <div className={loanType === "combo" ? "form-grid" : ""}>{legs.filter((leg) => loanType === leg || loanType === "combo").map((leg) =>
        <LegFields key={leg} leg={leg} amount={legAmount(leg)} onAmount={loanType === "combo" ? (value) => setSplit({ leg, value }) : undefined}
          draft={terms[leg]} onChange={(patch) => setTerms({ ...terms, [leg]: { ...terms[leg], ...patch } })} />)}</div>
      <div className="segmented" role="group" aria-label="还款方式">{methods.map((m) =>
        <button key={m} type="button" aria-pressed={m === method} onClick={() => setMethod(m)}>{methodNames[m]}</button>)}</div>
      {mode === "active" && <label className="field">首次还款月份<input type="month" value={start} onChange={(e) => setStart(e.target.value)} /></label>}
    </fieldset>
    <label className="check-label"><input type="checkbox" checked={useBalance} onChange={(e) => setUseBalance(e.target.checked)} />月冲时月缴不足可动用公积金余额抵扣</label>
    <section className="mortgage-preview" aria-label="实时测算"><h3 className="section-title"><Calculator size={17} />实时测算</h3>
      {waitingForCredit ? <LoadState loading={credit.loading} error={credit.error} onRetry={onRetry} /> : preview.result ? <dl className="mortgage-figures">
        <div><dt>首月月供</dt><dd>{money(preview.result.firstMonthPaymentCents)}</dd></div>
        <div><dt>公积金抵扣后银行卡自掏</dt><dd>{money(preview.result.firstMonthCashCents)}</dd></div>
        <div><dt>总利息</dt><dd>{money(preview.result.totalInterestCents)}</dd></div>
        <div><dt>还款总年数</dt><dd>{formatMonthsAsYearsMonths(preview.result.totalMonths)}</dd></div>
      </dl> : <p className="helper-text">{preview.error}</p>}
    </section>
    <label className="field">备注（选填）<input value={note} onChange={(e) => setNote(e.target.value)} /></label>
  </FormDialog>;
}
