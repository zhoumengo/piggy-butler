import { lazy, Suspense, useCallback, useState } from "react";
import { Archive, Boxes, Clock3, History, ListTree, Plus, Search, Sparkles, TriangleAlert, Utensils } from "lucide-react";
import { formatWeightGrams } from "../../shared/inventory";
import { formatCents } from "../../shared/money";
import type { InventoryBatchDetail, InventoryBatchFilter, InventorySummary } from "../../shared/types";
import { FormDialog, LoadState, useLedgerData, type LedgerLoad, type PageProps } from "../ledgerUi";
import { InventoryBatchCard, type BatchAction } from "../components/InventoryBatchCard";
import { InventoryBatchEditor } from "../components/InventoryBatchEditor";
import { InventoryCatalogDialog } from "../components/InventoryCatalogDialog";
import { emptyInventoryCatalog, type InventoryCatalog } from "../components/InventoryItemFields";
import { InventoryMovementDialog } from "../components/InventoryMovementDialog";
import { InventoryOperationDialog } from "../components/InventoryOperationDialog";
import { EmptyMascot } from "../components/PiggyMascot";

const InventoryAdvisorDialog = lazy(() => import("../components/InventoryAdvisorDialog"));
type Dialog = { kind: "inbound" | "manager" | "advisor" } | { kind: "history"; batch?: InventoryBatchDetail } |
  { kind: Exclude<BatchAction, "history">; batch: InventoryBatchDetail };
const alertLabels = { expired: "🔴 已过期", expiring: "🟠 临近保质期", best_before: "🟡 最佳赏味期", fresh: "🟢 新鲜" };
const defaultFilter: InventoryBatchFilter = { status: "active", sortBy: "urgency" };

function InventoryOverview({ summary: s }: { summary: InventorySummary }) {
  return <dl className="dashboard-metrics stock-metrics" aria-label="库存概览">
    <div className="card dashboard-metric"><dt>在库食材<span className="icon-tile mint"><Boxes size={17} /></span></dt>
      <dd>{s.activeCount} <small>件</small></dd><dd className="metric-detail">总重量 {formatWeightGrams(s.totalActiveWeightG)}</dd></div>
    <div className="card dashboard-metric"><dt>过期 / 临期预警<span className="icon-tile rose"><TriangleAlert size={17} /></span></dt>
      <dd>{s.urgentCount} <small>件</small></dd><dd className="metric-detail">
        <span className="text-rose-700">已过期 {s.alertCounts.expired} 件</span> · <span className="text-orange-700">临近保质期 {s.alertCounts.expiring} 件</span></dd></div>
    <div className="card dashboard-metric"><dt>最佳赏味期提醒<span className="icon-tile amber"><Clock3 size={17} /></span></dt>
      <dd>{s.alertCounts.best_before} <small>件</small></dd><dd className="metric-detail">临近或已过最佳赏味期</dd></div>
    <div className="card dashboard-metric"><dt>近 30 天消耗与浪费<span className="icon-tile plum"><Utensils size={17} /></span></dt>
      <dd className="usage-weight">{formatWeightGrams(s.consumedWeightG)} <small>已消耗</small></dd>
      <dd className="metric-detail">丢弃 {formatWeightGrams(s.discardedWeightG)} · 估算浪费 ¥{formatCents(s.estimatedWasteCents)}</dd></div>
  </dl>;
}

export function InventoryPage({ catalog, inventory, summary, revision, onChange, openSettings }: PageProps & {
  inventory: LedgerLoad<InventoryCatalog>; summary: LedgerLoad<InventorySummary>; openSettings(): void;
}) {
  const [filter, setFilter] = useState<InventoryBatchFilter>(defaultFilter);
  const [dialog, setDialog] = useState<Dialog>();
  const stockCatalog = inventory.data ?? emptyInventoryCatalog;
  const { zones, foodCategories } = stockCatalog;
  const catalogStale = inventory.loading || Boolean(inventory.error) || !inventory.data;
  const zoneId = zones.find((z) => z.id === filter.zoneId)?.id;
  const foodCategoryId = foodCategories.find((c) => c.id === filter.foodCategoryId)?.id;
  const load = useLedgerData(useCallback(() => window.ledgerApi.inventory.listBatches({ ...filter, zoneId, foodCategoryId }),
    [filter, zoneId, foodCategoryId, revision]));
  const rowsStale = load.loading || Boolean(load.error);
  const close = () => setDialog(undefined);
  const retry = () => onChange();
  const update = (patch: InventoryBatchFilter) => setFilter((previous) => ({ ...previous, ...patch }));
  const zoneCounts = new Map(summary.data?.zones.map((z) => [z.zoneId, z.activeCount]));
  const archived = zones.filter((z) => z.is_archived);

  return <div className="page-stack">
    <LoadState {...summary} error={summary.error && "库存汇总读取失败。" + summary.error + (summary.data ? " 当前显示上次统计。" : "")} onRetry={retry} />
    {summary.data && <InventoryOverview summary={summary.data} />}
    <LoadState {...inventory} error={inventory.error && "食材目录读取失败。" + inventory.error} onRetry={retry} />
    <div className="stock-toolbar">
      <button type="button" className="primary-button" disabled={catalogStale} onClick={() => setDialog({ kind: "inbound" })}><Plus size={16} />食材入库</button>
      <button type="button" className="quiet-button" onClick={() => setDialog({ kind: "advisor" })}><Sparkles size={16} />AI 清冰箱建议</button>
      <button type="button" className="quiet-button" disabled={catalogStale} onClick={() => setDialog({ kind: "manager" })}><ListTree size={16} />分区与品类管理</button>
      <button type="button" className="quiet-button" onClick={() => setDialog({ kind: "history" })}><History size={16} />出入库流水</button>
    </div>
    <section className="card" aria-label="库存筛选">
      <div className="stock-tabs" role="group" aria-label="存储分区">
        <button type="button" aria-pressed={zoneId === undefined} onClick={() => update({ zoneId: undefined })}>全部 <span>{summary.data?.activeCount ?? "—"}</span></button>
        {zones.filter((z) => !z.is_archived).map((z) => <button type="button" key={z.id} aria-pressed={zoneId === z.id}
          onClick={() => update({ zoneId: z.id })}>{z.name} <span>{zoneCounts.get(z.id) ?? "—"}</span></button>)}
        {archived.length > 0 && <select aria-label="已归档分区" value={archived.some((z) => z.id === zoneId) ? zoneId : ""}
          onChange={(e) => update({ zoneId: Number(e.target.value) || undefined })}>
          <option value="">已归档分区</option>{archived.map((z) => <option key={z.id} value={z.id}>{z.name}（{zoneCounts.get(z.id) ?? "—"} 件）</option>)}
        </select>}
      </div>
      <div className="stock-filters">
        <label className="field">批次状态<select value={filter.status} onChange={(e) => update({ status: e.target.value as InventoryBatchFilter["status"] })}>
          <option value="active">在库</option><option value="consumed">已吃完</option><option value="discarded">已丢弃</option><option value="all">全部</option>
        </select></label>
        <label className="field">新鲜度<select value={filter.alertLevel ?? ""} onChange={(e) => update({ alertLevel: (e.target.value || undefined) as InventoryBatchFilter["alertLevel"] })}>
          <option value="">全部状态</option>{Object.entries(alertLabels).map(([level, name]) => <option key={level} value={level}>{name}</option>)}
        </select></label>
        <label className="field">食材小类<select value={foodCategoryId ?? ""} onChange={(e) => update({ foodCategoryId: Number(e.target.value) || undefined })}>
          <option value="">全部品类</option>{foodCategories.map((c) => <option key={c.id} value={c.id}>{c.name}{c.is_archived && "（已归档）"}</option>)}
        </select></label>
        <label className="field">排序<select value={filter.sortBy} onChange={(e) => update({ sortBy: e.target.value as InventoryBatchFilter["sortBy"] })}>
          <option value="urgency">紧迫程度</option><option value="stored_days">已存天数</option><option value="remaining_weight">剩余重量</option>
          <option value="inbound_date">入库日期</option>
        </select></label>
        <label className="field">关键词<span className="search-field"><Search size={15} /><input type="search" placeholder="品名、备注、分区或小类"
          value={filter.keyword ?? ""} onChange={(e) => update({ keyword: e.target.value })} /></span></label>
      </div>
    </section>
    <section className="stock-list" aria-label="食材批次" aria-busy={load.loading}>
      <header className="flex items-center justify-between"><h2 className="section-title"><Archive size={18} />食材批次</h2>
        {load.data && <span className="chart-caption">{load.data.length} 个批次</span>}</header>
      <LoadState {...load} onRetry={retry} />
      {load.data?.map((batch) => <InventoryBatchCard key={batch.id} batch={batch} stale={rowsStale} catalogStale={catalogStale} onAction={(kind) => setDialog({ kind, batch })} />)}
      {!load.error && load.data?.length === 0 && <EmptyMascot variant="fridge" title="当前筛选条件下没有食材">
        换个分区看看，或点「食材入库」收好新买的菜。
      </EmptyMascot>}
    </section>
    {(dialog?.kind === "inbound" || dialog?.kind === "edit") && <InventoryBatchEditor inventory={stockCatalog} catalog={catalog}
      batch={dialog.kind === "edit" ? dialog.batch : undefined} zoneId={zoneId} onChange={onChange} onClose={close} />}
    {(dialog?.kind === "consume" || dialog?.kind === "transfer" || dialog?.kind === "discard") && <InventoryOperationDialog
      operation={dialog.kind} batch={dialog.batch} zones={zones} onChange={onChange} onClose={close} />}
    {dialog?.kind === "delete" && <FormDialog title="删除食材批次？" danger submitLabel="确认删除" onClose={close} onSubmit={async () => {
      await window.ledgerApi.inventory.removeBatch(dialog.batch.id); onChange("食材批次已删除");
    }}><p>删除「{dialog.batch.name}」及此批次的出入库流水？关联的账本交易会保留。</p></FormDialog>}
    {dialog?.kind === "history" && <InventoryMovementDialog batch={dialog.batch} revision={revision} onRetry={retry} onClose={close} />}
    {dialog?.kind === "manager" && <InventoryCatalogDialog inventory={stockCatalog} stale={catalogStale} onChange={onChange} onClose={close} />}
    {dialog?.kind === "advisor" && <Suspense fallback={<p role="status" className="muted">正在打开食材顾问…</p>}>
      <InventoryAdvisorDialog revision={revision} onClose={close} onRetry={retry} openSettings={openSettings} />
    </Suspense>}
  </div>;
}
