import { useCallback, useState } from "react";
import { History, Plus, Wallet } from "lucide-react";
import { localDate } from "../../shared/date";
import { formatCents } from "../../shared/money";
import type { HouseholdPressureContext, Member, ProvidentFundAccountDetail, ProvidentFundRecord } from "../../shared/types";
import { FormDialog, LedgerDialog, LoadState, MemberBadge, useLedgerAction, useLedgerData, type PageProps } from "../ledgerUi";
import { money, readAmount } from "../mortgageUi";

type Account = ProvidentFundAccountDetail;
type Dialog = { kind: "edit"; account?: Account } | { kind: "contribution" | "delete"; account: Account } | { kind: "history" };
type Actions = { onChange: PageProps["onChange"]; onClose(): void };
const recordNames: Record<ProvidentFundRecord["record_type"], string> = {
  contribution: "月度实缴", mortgage_offset: "月供抵扣", prepayment_offset: "提前冲本", withdraw: "提取", adjust: "余额调整",
};

function FundAccountDialog({ account, members, onChange, onClose }: Actions & { account?: Account; members: Member[] }) {
  const [memberId, setMemberId] = useState(account?.member_id ?? members[0]?.id);
  const [balance, setBalance] = useState(formatCents(account?.balance_cents ?? 0));
  const [monthly, setMonthly] = useState(formatCents(account?.monthly_contribution_cents ?? 0));
  const [split, setSplit] = useState(Boolean(account?.personal_contribution_cents || account?.company_contribution_cents));
  const [personal, setPersonal] = useState(formatCents(account?.personal_contribution_cents ?? 0));
  const [company, setCompany] = useState(formatCents(account?.company_contribution_cents ?? 0));
  const [note, setNote] = useState(account?.note ?? "");
  const personalCents = split ? readAmount(personal) : 0;
  const companyCents = split ? readAmount(company) : 0;
  const combined = personalCents !== null && companyCents !== null ? personalCents + companyCents : null;
  return <FormDialog title={account ? "编辑公积金账户" : "配置成员公积金"} onClose={onClose} onSubmit={async () => {
    const balanceCents = readAmount(balance);
    const monthlyCents = split ? combined : readAmount(monthly);
    if (!memberId) throw new Error("请选择家庭成员");
    if (balanceCents === null || monthlyCents === null || !Number.isSafeInteger(monthlyCents) || personalCents === null || companyCents === null)
      throw new Error("请输入有效的余额和月缴存额，单位为元，最多两位小数");
    await window.ledgerApi.mortgage.saveFundAccount({ member_id: memberId, balance_cents: balanceCents, monthly_contribution_cents: monthlyCents,
      personal_contribution_cents: personalCents, company_contribution_cents: companyCents, note });
    onChange("公积金账户已保存");
  }}>
    <label className="field">家庭成员<select value={memberId ?? ""} disabled={Boolean(account)} onChange={(e) => setMemberId(Number(e.target.value))}>
      {members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
    </select></label>
    <label className="field">当前余额（元）<input inputMode="decimal" value={balance} onChange={(e) => setBalance(e.target.value)} /></label>
    <label className="check-label"><input type="checkbox" checked={split} onChange={(e) => {
      if (!e.target.checked && combined !== null && Number.isSafeInteger(combined)) setMonthly(formatCents(combined));
      setSplit(e.target.checked);
    }} />分别填写个人和公司月缴存额</label>
    {split && <div className="form-grid">
      <label className="field">个人月缴存额（元）<input inputMode="decimal" value={personal} onChange={(e) => setPersonal(e.target.value)} /></label>
      <label className="field">公司月缴存额（元）<input inputMode="decimal" value={company} onChange={(e) => setCompany(e.target.value)} /></label>
    </div>}
    <label className="field">每月双边缴存额（元）<input inputMode="decimal" readOnly={split}
      value={split ? (combined !== null && Number.isSafeInteger(combined) ? formatCents(combined) : "") : monthly}
      onChange={(e) => setMonthly(e.target.value)} /></label>
    <label className="field">备注（选填）<input value={note} onChange={(e) => setNote(e.target.value)} /></label>
  </FormDialog>;
}

function ContributionDialog({ account, revision, onChange, onClose }: Actions & { account: Account; revision: number }) {
  const [month, setMonth] = useState(localDate().slice(0, 7));
  const [draft, setDraft] = useState<string>();
  const records = useLedgerData(useCallback(() => window.ledgerApi.mortgage.listFundRecords({ accountId: account.id }), [account.id, revision]));
  const prior = records.data?.find((r) => r.month === month && r.record_type === "contribution");
  const amount = draft ?? formatCents(prior?.amount_cents ?? account.monthly_contribution_cents);
  return <FormDialog title={account.member_name + " · 登记月缴"} submitLabel={prior ? "更新本月实缴" : "登记实缴"}
    submitDisabled={records.loading || Boolean(records.error)} onClose={onClose} onSubmit={async () => {
      const cents = readAmount(amount);
      if (cents === null) throw new Error("请填写实缴金额，最多两位小数");
      await window.ledgerApi.mortgage.recordMonthlyContribution({ account_id: account.id, month, amount_cents: cents });
      onChange(month + " 实缴已登记");
    }}>
    <LoadState {...records} onRetry={onChange} />
    <label className="field">实缴月份<input type="month" value={month} onChange={(e) => { setMonth(e.target.value); setDraft(undefined); }} /></label>
    <label className="field">实缴金额（元）<input inputMode="decimal" disabled={records.loading} value={amount} onChange={(e) => setDraft(e.target.value)} /></label>
    {prior && <p className="helper-text">当月已登记 {money(prior.amount_cents)}，保存后按差额更新余额。</p>}
  </FormDialog>;
}

function FundRecordsDialog({ accounts, revision, onClose, onChange }: Actions & { accounts: Account[]; revision: number }) {
  const [accountId, setAccountId] = useState<number>();
  const records = useLedgerData(useCallback(() => window.ledgerApi.mortgage.listFundRecords({ accountId }), [accountId, revision]));
  const names = new Map(accounts.map((a) => [a.id, a.member_name]));
  return <LedgerDialog wide title="公积金流水" onClose={onClose}><div className="dialog-body">
    <label className="field">公积金账户<select value={accountId ?? ""} onChange={(e) => setAccountId(Number(e.target.value) || undefined)}>
      <option value="">全部成员</option>{accounts.map((a) => <option key={a.id} value={a.id}>{a.member_name}</option>)}
    </select></label>
    <LoadState {...records} onRetry={onChange} />
    {records.data?.length === 0 && <p className="empty-line">暂无公积金流水</p>}
    {!!records.data?.length && <div className="table-scroll" aria-busy={records.loading}><table className="ledger-table">
      <thead><tr><th>月份</th><th>成员</th><th>类型</th><th>变动金额</th><th>变动后余额</th><th>备注</th></tr></thead>
      <tbody>{records.data.map((r) => <tr key={r.id}><td>{r.month}</td><td>{names.get(r.account_id)}</td><td>{recordNames[r.record_type]}</td>
        <td className="date-cell">{r.amount_cents > 0 ? "+" : ""}{money(r.amount_cents)}</td><td>{money(r.balance_after_cents)}</td><td>{r.note || "—"}</td></tr>)}</tbody>
    </table></div>}
  </div></LedgerDialog>;
}

export function ProvidentFundPanel({ catalog, revision, onChange, pressure }: PageProps & { pressure?: HouseholdPressureContext }) {
  const accounts = useLedgerData(useCallback(() => window.ledgerApi.mortgage.listFundAccounts(), [revision]));
  const [dialog, setDialog] = useState<Dialog>();
  const quick = useLedgerAction();
  const stale = accounts.loading || Boolean(accounts.error) || quick.busy;
  const available = catalog.members.filter((m) => !m.is_archived && !accounts.data?.some((a) => a.member_id === m.id));
  const close = () => setDialog(undefined);
  return <section className="card fund-panel" aria-label="家庭公积金账户">
    <header className="panel-head flex-wrap"><h2 className="section-title"><Wallet size={19} />家庭公积金账户</h2>
      <button className="text-button" disabled={stale} onClick={() => setDialog({ kind: "history" })}><History size={15} />公积金流水</button></header>
    <div className="fund-summary">
      <dl className="mortgage-figures"><div><dt>全家公积金总余额</dt><dd>{pressure ? money(pressure.totalFundBalanceCents) : "—"}</dd></div>
        <div><dt>全家每月双边缴存总额</dt><dd>{pressure ? money(pressure.monthlyContributionCents) : "—"}</dd></div></dl>
      <div className="row-actions"><button className="quiet-button" disabled={stale || !available.length} aria-label="+ 配置成员公积金"
        onClick={() => setDialog({ kind: "edit" })}><Plus size={15} />配置成员公积金</button>
        <button className="primary-button" disabled={stale || !accounts.data?.length} onClick={() => void quick.run(async () => {
          const month = localDate().slice(0, 7);
          const count = await window.ledgerApi.mortgage.quickRecordAllForMonth(month);
          onChange(count ? month + " 已登记 " + count + " 位成员的实缴" : "本月没有待登记的实缴");
        })}>一键登记本月实缴</button></div>
    </div>
    <LoadState {...accounts} onRetry={onChange} />
    {quick.error && <p className="error-text mx-5" role="alert">{quick.error}</p>}
    {accounts.data?.length === 0 && <p className="empty-line">配置成员的余额和每月缴存额，即可测算家庭月供能抵扣多少。</p>}
    {!!accounts.data?.length && <div className="mortgage-card-grid" aria-busy={accounts.loading}>{accounts.data.map((a) =>
      <article className="mortgage-item" key={a.id} aria-label={a.member_name + "公积金账户"}>
        <header className="flex flex-wrap items-center justify-between gap-2"><MemberBadge name={a.member_name} color={a.member_color} />
          <span className="badge">{a.latest_contribution_month ? a.latest_contribution_month + " 已缴" : "尚未登记实缴"}</span></header>
        <dl className="mortgage-values"><div><dt>当前余额</dt><dd>{money(a.balance_cents)}</dd></div>
          <div><dt>双边月缴{a.member_is_archived && "（已归档）"}</dt><dd>{money(a.monthly_contribution_cents)}</dd></div></dl>
        {(a.personal_contribution_cents > 0 || a.company_contribution_cents > 0) && <p className="chart-caption">
          个人 {money(a.personal_contribution_cents)} + 公司 {money(a.company_contribution_cents)}</p>}
        <div className="row-actions mt-3"><button className="text-button" disabled={stale} onClick={() => setDialog({ kind: "contribution", account: a })}>登记月缴</button>
          <button className="text-button" disabled={stale} onClick={() => setDialog({ kind: "edit", account: a })}>编辑</button>
          <button className="delete-link" disabled={stale} onClick={() => setDialog({ kind: "delete", account: a })}>删除</button></div>
      </article>)}</div>}
    {dialog?.kind === "edit" && <FundAccountDialog account={dialog.account} members={dialog.account
      ? catalog.members.filter((m) => m.id === dialog.account?.member_id) : available} onChange={onChange} onClose={close} />}
    {dialog?.kind === "contribution" && <ContributionDialog account={dialog.account} revision={revision} onChange={onChange} onClose={close} />}
    {dialog?.kind === "history" && <FundRecordsDialog accounts={accounts.data ?? []} revision={revision} onChange={onChange} onClose={close} />}
    {dialog?.kind === "delete" && <FormDialog title="删除公积金账户？" danger submitLabel="确认删除" onClose={close} onSubmit={async () => {
      await window.ledgerApi.mortgage.removeFundAccount(dialog.account.id); onChange("公积金账户已删除");
    }}><p>删除「{dialog.account.member_name}」的公积金账户及其全部公积金流水？</p></FormDialog>}
  </section>;
}
