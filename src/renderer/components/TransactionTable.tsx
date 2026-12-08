import { useCallback, useEffect, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, Plus, ReceiptText } from "lucide-react";
import { formatCents } from "../../shared/money";
import type { CommuteOccurrenceDetail, TransactionDetail, TransactionQuery } from "../../shared/types";
import { FormDialog, LoadState, MemberBadge, SignedAmount, useLedgerAction, useLedgerData, type PageProps } from "../ledgerUi";
import { CommuteAdjustModal } from "./CommuteAdjustModal";
import { EmptyMascot } from "./PiggyMascot";

interface TableProps extends PageProps {
  title: string;
  query: TransactionQuery;
  onPageChange(page: number, pageSize: number): void;
  onEdit(transaction: TransactionDetail): void;
  onCreate?(): void;
  showTotals?: boolean;
  children?: ReactNode;
}

export function TransactionTable({ title, query, catalog, revision, onPageChange, onEdit, onChange, onCreate, showTotals, children }: TableProps) {
  const [deleting, setDeleting] = useState<TransactionDetail>();
  const [adjusting, setAdjusting] = useState<CommuteOccurrenceDetail>();
  const action = useLedgerAction();
  const load = useLedgerData(useCallback(() => window.ledgerApi.transactions.list(query), [query, revision]));
  const result = !load.error ? load.data : undefined;
  const pages = result && Math.max(1, Math.ceil(result.total / query.pageSize));
  useEffect(() => {
    if (!load.loading && pages && query.page > pages) onPageChange(pages, query.pageSize);
  }, [load.loading, pages, query.page, query.pageSize, onPageChange]);

  return <>
    {showTotals && result && <dl className="summary-strip">
      <div><dt>筛选结果</dt><dd>{result.total} <small>笔</small></dd></div>
      <div><dt>总支出</dt><dd className="expense">¥{formatCents(result.expense_cents)}</dd></div>
      <div><dt>总收入</dt><dd className="income">¥{formatCents(result.income_cents)}</dd></div>
    </dl>}
    <section className="card" aria-label={title}>
      <header className="panel-head"><h2 className="section-title"><ReceiptText size={18} />{title}</h2>
        {onCreate && <button className="text-button" onClick={onCreate}><Plus size={16} />记一笔</button>}
        {!showTotals && result && <span className="muted">{result.total} 笔</span>}
      </header>
      {children}
      <LoadState {...load} onRetry={() => onChange()} />
      {action.error && <p className="error-text mx-5" role="alert">{action.error}</p>}
      {result && pages && (load.loading || query.page <= pages) && <>
        <div className="table-scroll"><table className="ledger-table">
          <thead><tr><th>日期</th><th>成员</th><th>大类 · 子标签</th><th>备注</th><th className="number-cell">金额</th><th>操作</th></tr></thead>
          <tbody>{result.items.map((row) => <tr key={row.id}>
            <td className="date-cell">{row.date}</td><td><MemberBadge name={row.member_name} color={row.member_color} /></td>
            <td>{row.category_name} <span className="muted">· {row.subtag_name}</span>
              {row.commute && <span className="badge ml-1">{row.commute.status === "auto" ? "自动通勤" : "已改通勤"}</span>}</td>
            <td className="note-cell">{row.note || "—"}</td>
            <td className="number-cell"><SignedAmount type={row.type} cents={row.amount_cents} /></td>
            <td><div className="row-actions">
              {row.commute && <button className="text-button" disabled={load.loading || action.busy} onClick={() => void action.run(async () => {
                setAdjusting(await window.ledgerApi.commute.getOccurrence(row.commute!.occurrence_id));
              })}>改通勤</button>}
              <button className="text-button" disabled={load.loading || action.busy} onClick={() => onEdit(row)}>编辑</button>
              <button className="delete-link" disabled={load.loading || action.busy} onClick={() => setDeleting(row)}>删除</button></div></td>
          </tr>)}</tbody>
        </table></div>
        {!result.items.length && <EmptyMascot variant="ledger" title="当前筛选条件下没有账单">
          换个日期看看，或点「记一笔」记下今天的收支。
        </EmptyMascot>}
        <footer className="pagination">
          <label>每页 <select aria-label="每页笔数" value={query.pageSize} onChange={(e) => onPageChange(1, Number(e.target.value))}>
            {[10, 20, 50].map((n) => <option key={n} value={n}>{n} 笔</option>)}</select></label>
          <div><button className="icon-button" disabled={query.page <= 1} aria-label="上一页"
            onClick={() => onPageChange(query.page - 1, query.pageSize)}><ChevronLeft size={17} /></button>
            <span>第 {query.page} / {pages} 页</span>
            <button className="icon-button" disabled={query.page >= pages} aria-label="下一页"
              onClick={() => onPageChange(query.page + 1, query.pageSize)}><ChevronRight size={17} /></button></div>
        </footer>
      </>}
    </section>
    {adjusting && <CommuteAdjustModal item={adjusting} catalog={catalog} onChange={onChange} onClose={() => setAdjusting(undefined)} />}
    {deleting && <FormDialog title="删除这笔账单？" submitLabel="确认删除" danger onClose={() => setDeleting(undefined)}
      onSubmit={async () => { await window.ledgerApi.transactions.remove(deleting.id); onChange("账单已删除"); }}>
      <p>{deleting.date}　<SignedAmount type={deleting.type} cents={deleting.amount_cents} /></p>
      {deleting.commute && <p className="helper-text">删除后，此班次会标记为已跳过。可在「周期与预算」选择该日期恢复。</p>}
      {deleting.recurring_template_id && deleting.recurring_period &&
        <p className="muted mt-2">若模板仍启用自动生成，下次启动会重新补记该月份。</p>}
    </FormDialog>}
  </>;
}
