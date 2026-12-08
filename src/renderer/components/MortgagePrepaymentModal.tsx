import { useCallback, useState } from "react";
import { isValidMonth, localDate } from "../../shared/date";
import { formatCents } from "../../shared/money";
import { formatMonthsAsYearsMonths } from "../../shared/mortgage";
import type { ActiveMortgageOverview, FundingSource, LoanLeg, PrepaymentStrategy } from "../../shared/types";
import { FormDialog, useLedgerData, type PageProps } from "../ledgerUi";
import { inWan, legNames, legs, money, readAmount, strategyNames } from "../mortgageUi";
import { MortgageExpenseFields, useMortgageExpense } from "./MortgageExpenseFields";

export function MortgagePrepaymentModal({ view, balance, catalog, revision, stale, onChange, onClose }: PageProps & {
  view: ActiveMortgageOverview; balance: number; stale: boolean; onClose(): void;
}) {
  const availableLegs = legs.filter((l) => view.remainingByLeg[l] > 0);
  const [leg, setLeg] = useState<LoanLeg>(availableLegs.includes("commercial") ? "commercial" : "fund");
  const [source, setSource] = useState<FundingSource>(balance > 0 ? "provident_fund" : "cash");
  const [unit, setUnit] = useState<"元" | "万元">("元");
  const [amount, setAmount] = useState("");
  const [month, setMonth] = useState(() => {
    const now = localDate().slice(0, 7);
    return view.plan.start_month && view.plan.start_month > now ? view.plan.start_month : now;
  });
  const [strategy, setStrategy] = useState<PrepaymentStrategy>("shorten_term");
  const [forecast, setForecast] = useState(true);
  const expense = useMortgageExpense(catalog);
  const cents = readAmount(amount, unit);
  const simulation = useLedgerData(useCallback(async () => {
    if (!cents || !isValidMonth(month)) return null;
    return window.ledgerApi.mortgage.simulatePlanPrepayment(view.plan.id, { month, loanLeg: leg, amount_cents: cents, includeProjectedPayments: forecast });
  }, [view.plan.id, month, leg, cents, forecast, revision]));
  const result = !simulation.loading && !simulation.error ? simulation.data : null;
  const projected = result && result.afterPeriod > view.payments.length;
  const insufficient = source === "provident_fund" && cents !== null && cents > balance;
  return <FormDialog wide title="提前还本 / 公积金年冲模拟器" onClose={onClose} submitLabel="确认落账执行提前还本"
    submitDisabled={stale || !result || insufficient || Boolean(projected)} onSubmit={async () => {
      if (!cents || !result) throw new Error("请先完成提前还本测算");
      await window.ledgerApi.mortgage.recordPrepayment({ mortgage_id: view.plan.id, month, loan_leg: leg, amount_cents: cents,
        strategy, funding_source: source, syncCashExpense: expense.forPosting(source === "cash") });
      onChange("已执行提前还本，剩余本金和期限已更新");
    }}>
    <p className="muted">{view.plan.name}</p>
    <div className="form-grid"><label className="field">贷款分项<select value={leg} onChange={(e) => setLeg(e.target.value as LoanLeg)}>
      {availableLegs.map((l) => <option key={l} value={l}>{legNames[l]}</option>)}</select></label>
      <label className="field">提前还本月份<input type="month" min={view.plan.start_month ?? undefined} value={month} onChange={(e) => setMonth(e.target.value)} /></label></div>
    {month > localDate().slice(0, 7) && <label className="check-label"><input type="checkbox" checked={forecast}
      onChange={(e) => setForecast(e.target.checked)} />测算时计入所选月份之前预计归还的月供</label>}
    <div className="form-grid"><label className="field">提前还本金额<input inputMode="decimal" value={amount} placeholder="输入金额" onChange={(e) => setAmount(e.target.value)} /></label>
      <label className="field">金额单位<select value={unit} onChange={(e) => {
        const next = e.target.value === "元" ? "元" : "万元";
        setAmount(cents === null ? "" : next === "元" ? formatCents(cents) : inWan(cents)); setUnit(next);
      }}><option>元</option><option>万元</option></select></label></div>
    <div className="flex flex-wrap items-center justify-between gap-2"><span className="muted">分项剩余本金 {money(view.remainingByLeg[leg])}</span>
      <button className="text-button" type="button" onClick={() => setAmount(unit === "元" ? formatCents(balance) : inWan(balance))}>填入当前公积金总余额</button></div>
    <div className="segmented" role="group" aria-label="资金来源">{(["provident_fund", "cash"] as const).map((s) =>
      <button type="button" key={s} aria-pressed={source === s} onClick={() => setSource(s)}>{s === "cash" ? "自有现金" : "公积金余额冲本"}</button>)}</div>
    {source === "cash" && <MortgageExpenseFields catalog={catalog} expense={expense} available label="将提前还本现金同步记入账本" />}
    {simulation.error && <p className="error-text" role="alert">{simulation.error}</p>}
    {insufficient && <p className="error-text">公积金可用余额为 {money(balance)}，请调整金额或资金来源。</p>}
    {result ? <fieldset className="mortgage-strategies"><legend className="field">选择还本策略</legend>
      {(["shorten_term", "reduce_payment"] as const).map((s) => {
        const r = result[s];
        return <label key={s} className="mortgage-strategy" data-selected={strategy === s}>
          <span><input type="radio" name="prepayment-strategy" checked={strategy === s} onChange={() => setStrategy(s)} /> {strategyNames[s]}</span>
          <strong>{s === "shorten_term" ? "少还 " + (r.savedMonths ? formatMonthsAsYearsMonths(r.savedMonths) : "0 个月")
            : "每月少还 " + money(r.monthlyReductionCents)}</strong>
          <span>新剩余年限 <b>{formatMonthsAsYearsMonths(r.remainingMonthsAfter)}</b></span>
          {view.plan.loan_type === "combo" && <span>{legNames[leg]}剩余 <b>{formatMonthsAsYearsMonths(r.legRemainingMonthsAfter)}</b></span>}
          <span>新月供 <b>{money(r.monthlyPaymentAfterCents)}</b></span><span>节省总利息 <b>{money(r.savedInterestCents)}</b></span>
        </label>;
      })}
    </fieldset> : !simulation.error && <p className="helper-text" role="status">{simulation.loading ? "正在测算两种策略…" : "填写有效月份和提前还本金额，即可对比两种策略。"}</p>}
    {projected && <p className="helper-text">结果包含预计归还的月供。执行前请登记这些月供，或取消计入预计月供，按实际本金重新测算。</p>}
  </FormDialog>;
}
