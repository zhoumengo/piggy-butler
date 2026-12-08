import { useCallback } from "react";
import type { InventoryBatchDetail, InventoryMovementAction } from "../../shared/types";
import { LedgerDialog, LoadState, useLedgerData } from "../ledgerUi";

const movementLabels: Record<InventoryMovementAction, string> = {
  inbound: "入库", consume: "取用", discard: "丢弃", transfer_out: "移出", transfer_in: "移入", adjust: "调整",
};
const signed = (n: number) => (n > 0 ? "+" : "") + n;

export function InventoryMovementDialog({ batch, revision, onRetry, onClose }: {
  batch?: InventoryBatchDetail; revision: number; onRetry(): void; onClose(): void;
}) {
  const id = batch?.id;
  const load = useLedgerData(useCallback(() => window.ledgerApi.inventory.listMovements(id === undefined ? { limit: 100 } : { batchId: id }), [id, revision]));
  return <LedgerDialog wide title={batch ? batch.name + " · 批次流水" : "出入库流水"} onClose={onClose}>
    <div className="dialog-body">
      <p className="chart-caption">{batch ? "批次 #" + batch.id : "所有分区 · 最近 100 条"}</p>
      <LoadState {...load} onRetry={onRetry} />
      {load.data?.length === 0 && <p className="empty-line">暂无出入库流水</p>}
      {load.data && load.data.length > 0 && <div className="table-scroll"><table className="ledger-table">
        <thead><tr><th>日期</th><th>品名</th><th>操作</th><th>重量变化</th><th>份数变化</th><th>相关分区</th><th>备注</th></tr></thead>
        <tbody>{load.data.map((m) => <tr key={m.id}>
          <td className="date-cell">{m.date}</td><td>{m.batch_name}</td><td><span className="badge">{movementLabels[m.action]}</span></td>
          <td className="date-cell">{signed(m.weight_delta_g)}g</td><td>{m.count_delta === null ? "—" : signed(m.count_delta)}</td>
          <td>{m.action === "transfer_out" && "至 "}{m.action === "transfer_in" && "从 "}{m.related_zone_name ?? "—"}</td>
          <td className="note-cell">{m.note || "—"}</td>
        </tr>)}</tbody>
      </table></div>}
    </div>
  </LedgerDialog>;
}
