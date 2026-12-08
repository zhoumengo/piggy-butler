import { useState } from "react";
import { localDate } from "../../shared/date";
import { formatWeightGrams, inventoryPortionCost } from "../../shared/inventory";
import { formatCents } from "../../shared/money";
import type { InventoryBatchDetail, StorageZone } from "../../shared/types";
import { FormDialog } from "../ledgerUi";
import { ShelfDateField } from "./InventoryItemFields";

const operations = {
  consume: { title: "取用", whole: "全部吃完", partial: "部分取用" },
  transfer: { title: "移库/解冻", whole: "整批移库", partial: "拆分部分移库" },
  discard: { title: "丢弃", whole: "全部丢弃", partial: "部分丢弃" },
};
export type StockOperation = keyof typeof operations;
const defrostDays = [2, 3, 7];

export function InventoryOperationDialog({ operation, batch, zones, onClose, onChange }: {
  operation: StockOperation; batch: InventoryBatchDetail; zones: StorageZone[]; onClose(): void; onChange(message: string): void;
}) {
  const labels = operations[operation];
  const targets = zones.filter((z) => !z.is_archived && z.id !== batch.zone_id);
  const [targetId, setTargetId] = useState(() => (targets.find((z) => z.temp_type === "chilled") ?? targets[0])?.id);
  const [whole, setWhole] = useState(true);
  const [weight, setWeight] = useState("");
  const [count, setCount] = useState("");
  const [date, setDate] = useState(localDate);
  const [best, setBest] = useState(batch.best_before_date ?? "");
  const [expiry, setExpiry] = useState(batch.expiry_date ?? "");
  const [note, setNote] = useState("");
  const grams = whole ? batch.remaining_weight_g : Number(weight);
  const validWeight = Number.isSafeInteger(grams) && grams > 0 && grams <= batch.remaining_weight_g;
  const fullWeight = grams === batch.remaining_weight_g;
  const enteredCount = !whole && count !== "" ? Number(count) : undefined;
  const validCount = enteredCount === undefined || (Number.isSafeInteger(enteredCount) && enteredCount > 0 &&
    enteredCount <= (batch.remaining_count ?? 0) && (!fullWeight || enteredCount === batch.remaining_count));
  let remainingCount = batch.remaining_count;
  if (remainingCount !== null) remainingCount = fullWeight ? 0 : remainingCount - (enteredCount ?? 0);
  const split = operation === "transfer" && !whole;
  const cost = validWeight && operation === "discard" ? inventoryPortionCost(batch, grams) : null;

  return <FormDialog title={labels.title} wide={operation === "transfer"} submitLabel={"确认" + (operation === "transfer" ? "移库" : labels.title)}
    danger={operation === "discard"} onClose={onClose} onSubmit={async () => {
      if (!validWeight) throw new Error("操作重量须为正整数克，且不能超过剩余重量");
      if (split && fullWeight) throw new Error("拆分重量须小于剩余重量，全部转移请选择整批移库");
      if (!validCount) throw new Error("请核对扣减份数，整批操作须包含全部剩余份数");
      const input = { weight_g: grams, count: enteredCount, date, note };
      const api = window.ledgerApi.inventory;
      if (operation === "transfer") {
        if (!targetId) throw new Error("请先在分区管理中添加其他可用分区");
        await api.transfer(batch.id, { ...input, target_zone_id: targetId, best_before_date: best || null, expiry_date: expiry || null });
      } else if (operation === "consume") {
        await api.consume(batch.id, { ...input, consumeAll: whole });
      } else {
        await api.discard(batch.id, { ...input, discardAll: whole });
      }
      onChange(batch.name + "已" + (operation === "transfer" ? "移库" : labels.title));
    }}>
    <div className="stock-operation-summary"><strong>{batch.name}</strong><span>{batch.zone_name} · 剩余 {formatWeightGrams(batch.remaining_weight_g)}
      {batch.remaining_count !== null && ` · ${batch.remaining_count} ${batch.count_unit || "份"}`}</span></div>
    <div className="segmented" role="group" aria-label="操作范围">
      <button type="button" aria-pressed={whole} onClick={() => setWhole(true)}>{labels.whole}</button>
      <button type="button" aria-pressed={!whole} onClick={() => setWhole(false)}>{labels.partial}</button>
    </div>
    {!whole && <div className="form-grid">
      <label className="field">操作重量（g）<input type="number" min="1" max={batch.remaining_weight_g} value={weight}
        onChange={(e) => setWeight(e.target.value)} /></label>
      {batch.remaining_count !== null && batch.remaining_count > 0 && <label className="field">扣减份数（选填）<input type="number" min="1"
        max={batch.remaining_count} value={count} onChange={(e) => setCount(e.target.value)} /></label>}
    </div>}
    <div className="form-grid">
      <label className="field">操作日期<input type="date" min="0001-01-01" max="9999-12-31" value={date} onChange={(e) => setDate(e.target.value)} /></label>
      {operation === "transfer" && <label className="field">目标分区<select value={targetId ?? ""} onChange={(e) => setTargetId(Number(e.target.value))}>
        {!targets.length && <option value="">暂无其他可用分区</option>}
        {targets.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
      </select></label>}
    </div>
    {operation === "transfer" && <div className="form-grid">
      <ShelfDateField label="移库后最佳赏味期" base={date} value={best} days={defrostDays} onChange={setBest} />
      <ShelfDateField label="移库后保质期" base={date} value={expiry} days={defrostDays} onChange={setExpiry} />
    </div>}
    <label className="field">流水备注（选填）<input value={note} onChange={(e) => setNote(e.target.value)} /></label>
    {validWeight && validCount && !(split && fullWeight) && <div className="stock-preview" aria-live="polite">
      <span>{operation === "transfer" ? "原分区余量" : "操作后剩余"} <strong>{formatWeightGrams(batch.remaining_weight_g - grams)}</strong>
        {remainingCount !== null && ` · ${remainingCount} ${batch.count_unit || "份"}`}</span>
      {operation === "transfer" && targetId && <span>移入{targets.find((z) => z.id === targetId)?.name} {formatWeightGrams(grams)}</span>}
      {operation === "discard" && <span>估算浪费金额 <strong>{cost === null ? "未登记成本" : "¥" + formatCents(cost)}</strong></span>}
    </div>}
  </FormDialog>;
}
