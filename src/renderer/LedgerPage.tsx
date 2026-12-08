import { useState } from "react";
import { Filter, RotateCcw, Search } from "lucide-react";
import type { EntryType, TransactionDetail, TransactionFilter, TransactionQuery } from "../shared/types";
import { DateRangeFields, MemberFilter } from "./components/TransactionFilters";
import { CsvExportButton } from "./components/CsvExportButton";
import { TransactionTable } from "./components/TransactionTable";
import { TodayCommuteBar } from "./components/TodayCommuteBar";
import type { PageProps } from "./ledgerUi";

export function LedgerPage({ catalog, revision, onChange, onEdit, onCreate, onNotice }: PageProps & {
  onEdit(transaction: TransactionDetail): void; onCreate(): void; onNotice(message: string): void;
}) {
  const [query, setQuery] = useState<TransactionQuery>({ page: 1, pageSize: 20 });
  const { page: _page, pageSize, ...currentFilter } = query;
  const update = (fields: TransactionFilter) => setQuery((q) => ({ ...q, ...fields, page: 1 }));
  const categories = catalog.categories.filter((c) => !query.type || c.type === query.type);
  const tags = catalog.subtags.filter((s) => s.category_id === query.categoryId);

  return <div className="page-stack">
    <TodayCommuteBar catalog={catalog} revision={revision} onChange={onChange} />
    <section className="card">
      <header className="panel-head"><h2 className="section-title"><Filter size={18} />筛选账单</h2>
        <div className="row-actions">
          <button type="button" className="text-button" onClick={() => setQuery({ page: 1, pageSize })}>
            <RotateCcw size={14} />重置筛选</button>
          <CsvExportButton filter={currentFilter} onNotice={onNotice} />
        </div>
      </header>
      <div className="panel-body filter-body">
        <DateRangeFields range={query} onChange={update} />
        <div className="filter-grid">
          <label className="field">类型<select value={query.type ?? ""} onChange={(e) =>
            update({ type: (e.target.value || undefined) as EntryType | undefined, categoryId: undefined, subtagId: undefined })}>
            <option value="">全部类型</option><option value="expense">支出</option><option value="income">收入</option>
          </select></label>
          <label className="field">大类<select value={query.categoryId ?? ""} onChange={(e) =>
            update({ categoryId: Number(e.target.value) || undefined, subtagId: undefined })}>
            <option value="">全部大类</option>
            {categories.map((c) => <option key={c.id} value={c.id}>{c.name}{c.is_archived && "（已归档）"}</option>)}
          </select></label>
          <label className="field">子标签<select disabled={!query.categoryId} value={query.subtagId ?? ""}
            onChange={(e) => update({ subtagId: Number(e.target.value) || undefined })}>
            <option value="">全部子标签</option>
            {tags.map((s) => <option key={s.id} value={s.id}>{s.name}{s.is_archived && "（已归档）"}</option>)}
          </select></label>
          <label className="field">关键词<span className="search-field"><Search size={15} />
            <input type="search" placeholder="备注、分类或成员" value={query.keyword ?? ""}
              onChange={(e) => update({ keyword: e.target.value })} /></span></label>
        </div>
        <MemberFilter members={catalog.members} selected={query.memberIds} onChange={(memberIds) => update({ memberIds })} />
      </div>
    </section>
    <TransactionTable title="收支流水" query={query} catalog={catalog} revision={revision} onEdit={onEdit} onChange={onChange} onCreate={onCreate} showTotals
      onPageChange={(page, pageSize) => setQuery((q) => ({ ...q, page, pageSize }))} />
  </div>;
}
