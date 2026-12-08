import type { InventoryBatchDetail } from "../../shared/types";
import { formatWeightGrams } from "../../shared/inventory";
import { formatCents } from "../../shared/money";
import type { StockOperation } from "./InventoryOperationDialog";

export type BatchAction = StockOperation | "edit" | "history" | "delete";

export function InventoryBatchCard({ batch, stale, catalogStale, onAction }: {
  batch: InventoryBatchDetail; stale: boolean; catalogStale: boolean; onAction(action: BatchAction): void;
}) {
  return <article className="stock-batch" data-alert={batch.alertLevel} aria-label={batch.name + " · " + batch.zone_name}>
    <div className="stock-batch-top">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2"><h3>{batch.name}</h3><span className="stock-freshness">{batch.statusLabel}</span>
          {batch.status !== "active" && <span className="badge">{batch.status === "consumed" ? "已吃完" : "已丢弃"}</span>}
        </div>
        <p className="stock-detail">{batch.zone_name} · {batch.food_category_name}</p>
      </div>
      {batch.cost_cents !== null && <span className="stock-cost">成本 <b>¥{formatCents(batch.cost_cents)}</b></span>}
    </div>
    <div className="stock-batch-data">
      <div>
        <div className="stock-weight"><span>剩余重量 <strong>{formatWeightGrams(batch.remaining_weight_g)}</strong></span>
          {batch.initial_count !== null && <span>{batch.remaining_count} / {batch.initial_count} {batch.count_unit || "份"}</span>}</div>
        <progress aria-label="剩余重量占初始重量" max={batch.initial_weight_g} value={batch.remaining_weight_g} />
        <p className="stock-detail">初始 {formatWeightGrams(batch.initial_weight_g)}</p>
      </div>
      <div className="stock-dates"><span>已存储 <b>{batch.storedDays} 天</b> · {batch.inbound_date} 入库</span>
        <span>保质期至 <b>{batch.expiry_date ?? "未设置"}</b></span>
        <span>最佳赏味期至 <b>{batch.best_before_date ?? "未设置"}</b></span></div>
    </div>
    {batch.note && <p className="stock-note">{batch.note}</p>}
    <div className="stock-batch-actions">
      {batch.status === "active" && <>
        <button type="button" className="stock-use" disabled={stale} onClick={() => onAction("consume")}>取用</button>
        <button type="button" className="text-button" disabled={stale || catalogStale} onClick={() => onAction("transfer")}>移库/解冻</button>
        <button type="button" className="text-button" disabled={stale} onClick={() => onAction("discard")}>丢弃</button>
        <button type="button" className="text-button" disabled={stale || catalogStale} onClick={() => onAction("edit")}>编辑</button>
      </>}
      <button type="button" className="text-button" disabled={stale} onClick={() => onAction("history")}>流水</button>
      <button type="button" className="delete-link ml-auto" disabled={stale} onClick={() => onAction("delete")}>删除</button>
    </div>
  </article>;
}
