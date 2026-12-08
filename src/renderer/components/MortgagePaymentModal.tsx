import { useCallback, useState } from "react";
import { isValidMonth, localDate } from "../../shared/date";
import { formatCents } from "../../shared/money";
import type { ActiveMortgageOverview } from "../../shared/types";
import { FormDialog, LoadState, useLedgerData, type PageProps } from "../ledgerUi";
import { money, readAmount } from "../mortgageUi";
import { MortgageExpenseFields, useMortgageExpense } from "./MortgageExpenseFields";

export function MortgagePaymentModal({ view, balance, catalog, revision, stale, onChange, onClose }: PageProps & {
  view: ActiveMortgageOverview; balance: number; stale: boolean; onClose(): void;
}) {
  const [month, setMonth] = useState(view.nextDueMonth ?? localDate().slice(0, 7));
  const [draftOffset, setDraftOffset] = useState<string>();
  const [deductChoice, setDeductChoice] = useState<boolean>();
  const expense = useMortgageExpense(catalog);
  const [note, setNote] = useState("");
  const estimate = useLedgerData(useCallback(async () => {
    if (!isValidMonth(month)) return null;
    const scheduled = view.calculation.monthlySchedule[view.payments.length];
    if (month === view.nextDueMonth && scheduled) return { total_payment_cents: view.nextPaymentCents,
      principal_cents: scheduled.principal_cents, interest_cents: scheduled.interest_cents,
      fund_offset_cents: view.estimatedFundOffsetCents, cash_paid_cents: view.estimatedCashCents };
    return window.ledgerApi.mortgage.previewPayment(view.plan.id, month);
  }, [view, month, revision]));
  const quote = estimate.loading || estimate.error ? undefined : estimate.data;
  const offsetText = draftOffset ?? (quote ? formatCents(quote.fund_offset_cents) : "");
  const offset = readAmount(offsetText);
  const cash = quote && offset !== null && offset <= quote.total_payment_cents ? quote.total_payment_cents - offset : null;
  const deduct = Boolean(offset) && (deductChoice ?? true);
  const insufficient = deduct && offset !== null && offset > balance;
  return <FormDialog title="登记月度还贷" onClose={onClose} submitLabel="确认登记还贷"
    submitDisabled={stale || !quote || cash === null || insufficient} onSubmit={async () => {
      if (!quote || offset === null || cash === null) throw new Error("请确认本期金额");
      await window.ledgerApi.mortgage.recordPayment({ mortgage_id: view.plan.id, month, ...quote, fund_offset_cents: offset, cash_paid_cents: cash,
        deductFundBalance: deduct, syncCashExpense: expense.forPosting(cash > 0), note: note.trim() || undefined });
      onChange(month + " 房贷还款已登记");
    }}>
    <p className="muted">{view.plan.name}</p>
    <label className="field">还款月份<input type="month" value={month} min={view.plan.start_month ?? undefined}
      onChange={(e) => { setMonth(e.target.value); setDraftOffset(undefined); setDeductChoice(undefined); }} /></label>
    <LoadState {...estimate} onRetry={onChange} />
    <dl className="mortgage-values mortgage-inset"><div><dt>本期月供</dt><dd>{quote ? money(quote.total_payment_cents) : "—"}</dd></div>
      <div><dt>应还本金</dt><dd>{quote ? money(quote.principal_cents) : "—"}</dd></div>
      <div><dt>应还利息</dt><dd>{quote ? money(quote.interest_cents) : "—"}</dd></div></dl>
    <div className="form-grid"><label className="field">公积金抵扣（元）<input inputMode="decimal" value={offsetText}
      onChange={(e) => setDraftOffset(e.target.value)} /></label>
      <label className="field">银行卡自掏（元）<input readOnly value={cash !== null ? formatCents(cash) : ""} /></label></div>
    {quote && cash === null && <p className="error-text">抵扣金额须在零至本期月供之间，最多两位小数。</p>}
    <label className="check-label"><input type="checkbox" disabled={!offset} checked={deduct}
      onChange={(e) => setDeductChoice(e.target.checked)} />从公积金账户扣减抵扣额</label>
    {insufficient && <p className="error-text">可扣账户余额为 {money(balance)}。请先登记实缴、调整抵扣额，或取消账户扣减。</p>}
    <MortgageExpenseFields catalog={catalog} expense={expense} available={cash !== null && cash > 0}
      label="将本月银行卡自掏现金同步记入账本（住房 → 房贷）" />
    <label className="field">备注（选填）<input value={note} onChange={(e) => setNote(e.target.value)} /></label>
  </FormDialog>;
}
