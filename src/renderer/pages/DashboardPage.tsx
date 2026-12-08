import { useCallback, useMemo, useState } from "react";
import {
  ArrowDownLeft, ArrowLeft, ArrowUpRight, ChartColumn, ChartNoAxesCombined, ChevronRight, CirclePercent,
  Coins, SlidersHorizontal, Wallet, X,
} from "lucide-react";
import { getPresetRange, isValidDate } from "../../shared/date";
import { formatCents } from "../../shared/money";
import type { DateRange, EntryType, MonthlyBudgets, Totals, TransactionDetail, TransactionQuery } from "../../shared/types";
import { ProgressCard } from "../BudgetPanel";
import { BreakdownChart, MonthlyTrendChart, type ComparisonMode } from "../components/DashboardCharts";
import { DateRangeFields, CategoryExcludeFilter, MemberFilter } from "../components/TransactionFilters";
import { TransactionTable } from "../components/TransactionTable";
import { TodayCommuteBar } from "../components/TodayCommuteBar";
import { LoadState, MemberBadge, TypeSwitch, useLedgerData, type Catalog, type PageProps } from "../ledgerUi";

type DashboardQuery = TransactionQuery & { type: EntryType; memberIds: number[]; excludedCategoryIds: number[] };
type DashboardFilters = Omit<DashboardQuery, "page" | "pageSize">;
interface DashboardProps extends PageProps { onEdit(transaction: TransactionDetail): void }
const savingsPercent = new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 2 });
const excludedStorageKey = "piggy-butler:dashboard-excluded-categories";

function readStoredExcludedCategories(validIds: Set<number>): number[] {
  try {
    const raw = window.localStorage.getItem(excludedStorageKey);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return [...new Set(parsed.filter((id): id is number => typeof id === "number" && Number.isSafeInteger(id) && validIds.has(id)))];
  } catch {
    return [];
  }
}

export function clearStoredExcludedCategories(): void {
  try {
    window.localStorage.removeItem(excludedStorageKey);
  } catch {}
}

function writeStoredExcludedCategories(ids: number[]): void {
  try {
    if (ids.length) window.localStorage.setItem(excludedStorageKey, JSON.stringify(ids));
    else clearStoredExcludedCategories();
  } catch {}
}

function dateLabel({ startDate, endDate }: DateRange) {
  if (startDate && endDate) return startDate + " 至 " + endDate;
  if (startDate) return startDate + " 起";
  if (endDate) return "截至 " + endDate;
  return "全部日期";
}

function SummaryCards({ totals }: { totals: Totals }) {
  const cards = [
    { label: "区间总支出", value: "¥" + formatCents(totals.expense_cents), icon: ArrowUpRight, tone: "rose", amountClass: "expense" },
    { label: "区间总收入", value: "¥" + formatCents(totals.income_cents), icon: ArrowDownLeft, tone: "mint", amountClass: "income" },
    { label: "区间结余", value: "¥" + formatCents(totals.balance_cents), icon: Coins, tone: "plum" },
    { label: "结余率", value: totals.savingsRate === null ? "--" : savingsPercent.format(totals.savingsRate), icon: CirclePercent, tone: "amber" },
  ];
  return <dl className="dashboard-metrics">{cards.map(({ label, value, icon: Icon, tone, amountClass }) =>
    <div className="card dashboard-metric" key={label}>
      <dt><span>{label}</span><span className={"icon-tile " + tone}><Icon size={17} /></span></dt><dd className={amountClass}>{value}</dd>
    </div>)}</dl>;
}

function BudgetBanner({ budget, categories }: { budget: MonthlyBudgets; categories: Catalog["categories"] }) {
  const alerts = budget.categories.filter((item) => item.status !== "normal");
  return <section className="card dashboard-budget">
    <header><h2 className="section-title"><Wallet size={18} />家庭月度预算</h2><span className="muted">{budget.month}</span></header>
    {budget.total && <ProgressCard item={budget.total} name="全家总支出" />}
    {budget.categories.length > 0 && <div className="budget-alerts">
      {alerts.map((item) => {
        let status = item.status === "over" ? "已达预算" : "接近上限";
        if (item.remaining_cents < 0) status = "超支 ¥" + formatCents(-item.remaining_cents);
        return <span key={item.id} className={"category-alert " + item.status}>
          {categories.find((c) => c.id === item.category_id)?.name} · {status}
        </span>;
      })}
      {!alerts.length && <span className="muted">{budget.categories.length} 项分类预算均低于预警线</span>}
    </div>}
  </section>;
}

export function DashboardPage(props: DashboardProps) {
  const validCategoryIds = useMemo(() => new Set(props.catalog.categories.map((c) => c.id)), [props.catalog.categories]);
  const [query, setQuery] = useState<DashboardQuery>(() => ({
    ...getPresetRange("本月"),
    memberIds: [],
    excludedCategoryIds: readStoredExcludedCategories(new Set(props.catalog.categories.map((c) => c.id))),
    type: "expense",
    page: 1,
    pageSize: 10,
  }));
  const activeExcluded = useMemo(
    () => query.excludedCategoryIds.filter((id) => validCategoryIds.has(id)),
    [query.excludedCategoryIds, validCategoryIds],
  );
  const effectiveQuery = useMemo(
    () => activeExcluded.length === query.excludedCategoryIds.length ? query : { ...query, excludedCategoryIds: activeExcluded },
    [query, activeExcluded],
  );
  const update = (fields: Partial<DashboardFilters>) => setQuery((q) => ({ ...q, ...fields, page: 1 }));
  const updateExcluded = (ids: number[]) => {
    const next = [...new Set(ids.filter((id) => validCategoryIds.has(id)))];
    writeStoredExcludedCategories(next);
    setQuery((q) => {
      const clearDrilldown = q.categoryId !== undefined && next.includes(q.categoryId);
      return {
        ...q,
        excludedCategoryIds: next,
        categoryId: clearDrilldown ? undefined : q.categoryId,
        subtagId: clearDrilldown ? undefined : q.subtagId,
        page: 1,
      };
    });
  };
  const changePage = useCallback((page: number, pageSize: number) => setQuery((q) => ({ ...q, page, pageSize })), []);
  let dateError = "";
  if ([effectiveQuery.startDate, effectiveQuery.endDate].some((date) => date !== undefined && !isValidDate(date))) dateError = "请选择有效的公历日期";
  if (effectiveQuery.startDate && effectiveQuery.endDate && effectiveQuery.startDate > effectiveQuery.endDate) dateError = "开始日期不能晚于结束日期";
  return <div className="page-stack">
    <TodayCommuteBar {...props} />
    <section className="card dashboard-filters" aria-label="看板筛选">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="section-title"><SlidersHorizontal size={17} />统计范围</h2>
        {activeExcluded.length > 0 && <span className="chart-caption mt-0">已隐藏 {activeExcluded.length} 个分类（不计入以下统计、图表与关联明细）</span>}
      </div>
      <DateRangeFields range={effectiveQuery} onChange={update} />
      <MemberFilter members={props.catalog.members} selected={effectiveQuery.memberIds} onChange={(memberIds) => update({ memberIds })} />
      <CategoryExcludeFilter categories={props.catalog.categories} activeType={effectiveQuery.type} excluded={activeExcluded} onChange={updateExcluded} />
    </section>
    {dateError ? <p className="error-text" role="alert">{dateError}</p>
      : <DashboardResults {...props} query={effectiveQuery} update={update} updateExcluded={updateExcluded} changePage={changePage} />}
  </div>;
}

function DashboardResults({ catalog, revision, onChange, onEdit, query, update, updateExcluded, changePage }: DashboardProps & {
  query: DashboardQuery; update(fields: Partial<DashboardFilters>): void; updateExcluded(ids: number[]): void; changePage(page: number, pageSize: number): void;
}) {
  const [mode, setMode] = useState<ComparisonMode>("grouped");
  const { startDate, endDate, memberIds, excludedCategoryIds, type, categoryId, subtagId } = query;
  const filter = useMemo(() => ({ startDate, endDate, memberIds, excludedCategoryIds }), [startDate, endDate, memberIds, excludedCategoryIds]);
  const excludedCategories = useMemo(
    () => catalog.categories.filter((c) => excludedCategoryIds.includes(c.id)),
    [catalog.categories, excludedCategoryIds],
  );
  const members = useMemo(() => catalog.members.filter((m) => !memberIds.length || memberIds.includes(m.id)), [catalog.members, memberIds]);
  const compare = memberIds.length !== 1;
  const summaryLoad = useLedgerData(useCallback(() => window.ledgerApi.analytics.summary(filter), [filter, revision]));
  const chartLoad = useLedgerData(useCallback(async () => ({
    bars: await window.ledgerApi.analytics.breakdown({ ...filter, type, categoryId }),
    members,
    compare,
  }), [filter, type, categoryId, members, compare, revision]));
  const summary = !summaryLoad.error ? summaryLoad.data : undefined;
  const chartSnapshot = !chartLoad.error ? chartLoad.data : undefined;
  const bars = chartSnapshot?.bars;
  const category = catalog.categories.find((c) => c.id === categoryId);
  const subtag = catalog.subtags.find((s) => s.id === subtagId);
  function selectBar(id: number) {
    if (chartLoad.loading) return;
    if (categoryId === undefined) return update({ categoryId: id, subtagId: undefined });
    update({ subtagId: id === subtagId ? undefined : id });
  }
  return <>
    <LoadState {...summaryLoad} onRetry={() => onChange()} />
    {summary && <>
      <SummaryCards totals={summary.totals} />
      {summary.budget && <BudgetBanner budget={summary.budget} categories={catalog.categories} />}
    </>}
    <section className="card" aria-label="分类与子标签对比">
      <header className="panel-head chart-head">
        <h2 className="section-title"><ChartColumn size={19} />{category ? "子标签" : "分类"}收支对比</h2>
        <div className="chart-controls">
          <TypeSwitch value={type} onChange={(value) => { if (value !== type) update({ type: value, categoryId: undefined, subtagId: undefined }); }} />
          <div className="segmented" role="group" aria-label="成员对比方式">
            {(["grouped", "stacked"] as const).map((value) => <button key={value} type="button" disabled={!compare} aria-pressed={compare && mode === value}
              onClick={() => setMode(value)}>{value === "grouped" ? "分组对比" : "堆叠总览"}</button>)}
          </div>
        </div>
      </header>
      <div className="chart-toolbar">
        <nav aria-label="分类路径" className="chart-breadcrumb">全部分类{category && <><ChevronRight size={14} /><strong>{category.name}</strong></>}</nav>
        {category && <button className="text-button" onClick={() => update({ categoryId: undefined, subtagId: undefined })}><ArrowLeft size={14} />返回大类</button>}
        {subtag && <button className="filter-chip active" onClick={() => update({ subtagId: undefined })} aria-label={"清除子标签 " + subtag.name}>
          {subtag.name}<X size={13} /></button>}
        {Boolean(bars?.length) && <span className="chart-hint">{category ? "点击子标签筛选明细" : "点击分类查看子标签"}</span>}
      </div>
      <LoadState {...chartLoad} onRetry={() => onChange()} />
      {bars && <>
        {bars.length > 0 && <label className="sr-only focus-within:not-sr-only">按名称选择{category ? "子标签" : "大类"}
          <select value={subtagId ?? ""} onChange={(e) => e.target.value ? selectBar(Number(e.target.value)) : update({ subtagId: undefined })}>
            <option value="">{category ? "全部子标签" : "选择大类"}</option>
            {bars.map((bar) => <option key={bar.id} value={bar.id}>{bar.name}</option>)}
          </select></label>}
        <BreakdownChart bars={chartSnapshot!.bars} members={chartSnapshot!.members} mode={mode} compare={chartSnapshot!.compare} selectedId={subtagId} onSelect={selectBar} />
      </>}
    </section>
    {summary && <section className="card" aria-label="按月收支趋势">
      <header className="panel-head chart-head">
        <div><h2 className="section-title"><ChartNoAxesCombined size={19} />按月收支趋势</h2>
          {summary.trend.expandedToSixMonths && <p className="chart-caption">单月区间自动展示近 {summary.trend.months.length} 个月趋势</p>}</div>
        <span className="chart-range">{dateLabel(summary.trend.range)}</span>
      </header>
      <MonthlyTrendChart trend={summary.trend} />
    </section>}
    <TransactionTable title="关联账单明细" query={query} catalog={catalog} revision={revision} onEdit={onEdit} onChange={onChange} onPageChange={changePage}>
      <div className="filter-context" aria-label="当前明细筛选">
        <span className="filter-chip">{dateLabel(filter)}</span>
        {memberIds.length ? members.map((m) => <MemberBadge key={m.id} color={m.color} name={m.name} />) : <span className="filter-chip">全部成员</span>}
        <span className="filter-chip">{type === "expense" ? "支出" : "收入"}</span>
        {category && <span className="filter-chip">{category.name}</span>}
        {subtag && <span className="filter-chip active">{subtag.name}</span>}
        {excludedCategories.map((c) => <button key={c.id} type="button" className="filter-chip excluded"
          aria-label={"恢复展示分类 " + c.name} onClick={() => updateExcluded(excludedCategoryIds.filter((id) => id !== c.id))}>
          已隐藏：{c.name}<X size={12} />
        </button>)}
      </div>
    </TransactionTable>
  </>;
}
