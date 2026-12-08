import { useState } from "react";
import { localDate } from "../../shared/date";
import { formatCents } from "../../shared/money";
import type { InventoryBatchDetail } from "../../shared/types";
import { categoriesFor, EntryAssignments, initialEntry, tagsFor } from "../EntryFields";
import { FormDialog, type Catalog } from "../ledgerUi";
import { InventoryItemFields, newInventoryItem, readInventoryItem, type InventoryCatalog, type InventoryItemForm } from "./InventoryItemFields";

export function InventoryBatchEditor({ inventory, catalog, batch, zoneId, onChange, onClose }: {
  inventory: InventoryCatalog; catalog: Catalog; batch?: InventoryBatchDetail; zoneId?: number;
  onChange(message: string): void; onClose(): void;
}) {
  const [date, setDate] = useState(() => batch?.inbound_date ?? localDate());
  const [item, setItem] = useState<InventoryItemForm>(() => {
    if (batch) return { name: batch.name, zone_id: batch.zone_id, food_category_id: batch.food_category_id,
      weight: String(batch.initial_weight_g), count: batch.initial_count?.toString() ?? "", count_unit: batch.count_unit,
      best_before_date: batch.best_before_date ?? "", expiry_date: batch.expiry_date ?? "",
      cost: batch.cost_cents === null ? "" : formatCents(batch.cost_cents), note: batch.note };
    const initial = newInventoryItem(inventory);
    if (inventory.zones.some((z) => z.id === zoneId && !z.is_archived)) initial.zone_id = zoneId!;
    return initial;
  });
  const [remainingWeight, setRemainingWeight] = useState(String(batch?.remaining_weight_g ?? ""));
  const [remainingCount, setRemainingCount] = useState(batch?.remaining_count?.toString());
  const [recordExpense, setRecordExpense] = useState(false);
  const [assignment, setAssignment] = useState(() => {
    const entry = initialEntry(catalog);
    const food = categoriesFor(catalog, "expense").find((c) => c.name === "食物");
    const tag = food && tagsFor(catalog, food.id)[0];
    return tag ? { ...entry, category_id: tag.category_id, subtag_id: tag.id } : entry;
  });
  return <FormDialog wide title={batch ? "编辑食材批次" : "食材入库"} submitLabel={batch ? "保存更改" : "确认入库"} onClose={onClose}
    onSubmit={async () => {
      const { weight_g, count, ...fields } = readInventoryItem(item, date);
      const api = window.ledgerApi.inventory;
      if (batch) {
        if (remainingWeight === "") throw new Error("请填写剩余重量");
        if (count !== null && remainingCount === "") throw new Error("请填写剩余份数");
        await api.updateBatch(batch.id, { ...fields, initial_weight_g: weight_g, initial_count: count,
          remaining_weight_g: Number(remainingWeight), remaining_count: count === null ? null : Number(remainingCount ?? count) });
        onChange("批次已更新");
        return;
      }
      if (recordExpense && !fields.cost_cents) throw new Error("顺带记账时，请填写大于零的成本金额");
      const { member_id, category_id, subtag_id } = assignment;
      await api.inbound({ ...fields, weight_g, count,
        recordExpense: recordExpense ? { member_id, category_id, subtag_id, note: fields.note || fields.name } : undefined });
      onChange(recordExpense ? "食材已入库，支出已记入账本" : "食材已入库");
    }}>
    <InventoryItemFields inventory={inventory} value={item} original={batch} onChange={(patch) => setItem({ ...item, ...patch })}
      inboundDate={date} onDateChange={setDate} />
    {batch && <div className="form-grid">
      <label className="field">剩余重量（g）<input type="number" min="0" max={item.weight} value={remainingWeight}
        onChange={(e) => setRemainingWeight(e.target.value)} /></label>
      {item.count !== "" && <label className="field">剩余份数<input type="number" min="0" max={item.count}
        value={remainingCount ?? item.count} onChange={(e) => setRemainingCount(e.target.value)} /></label>}
    </div>}
    {!batch && <div className="stock-link">
      <label className="check-label mt-0"><input type="checkbox" checked={recordExpense}
        onChange={(e) => setRecordExpense(e.target.checked)} />顺带记一笔支出</label>
      {recordExpense && <div className="mt-3 space-y-3">
        <p className="chart-caption">按入库日期和成本金额记账。</p>
        <EntryAssignments catalog={catalog} value={assignment} onChange={(patch) => setAssignment({ ...assignment, ...patch })} />
      </div>}
    </div>}
  </FormDialog>;
}
