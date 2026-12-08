import { canAssignItem } from "../../shared/catalog";
import { localDate } from "../../shared/date";
import { inventoryPortionCost } from "../../shared/inventory";
import type {
  InventoryBatch, InventoryBatchEditInput, InventoryConsumeInput, InventoryDiscardInput, InventoryItemInput,
  InventoryMovement, InventoryTransferInput,
} from "../../shared/types";
import type { LedgerDatabase } from "../db/database";
import { getRow, requireBoolean, requireDate, requireInteger, requireName, saveRow } from "./records";

type ShelfDates = Pick<InventoryBatch, "best_before_date" | "expiry_date">;

function shelfDates(input: Partial<ShelfDates>, previous?: ShelfDates): ShelfDates {
  const { best_before_date: best = previous?.best_before_date ?? null, expiry_date: expiry = previous?.expiry_date ?? null } = input;
  if (best !== null) requireDate(best);
  if (expiry !== null) requireDate(expiry);
  if (best !== null && expiry !== null && best > expiry) throw new Error("最佳赏味日不能晚于到期日");
  return { best_before_date: best, expiry_date: expiry };
}

function stockText(value = ""): string {
  if (typeof value !== "string") throw new Error("备注和份数单位必须为文本");
  return value.trim();
}

function metadata(db: LedgerDatabase, input: Omit<InventoryItemInput, "weight_g" | "count">, previous?: InventoryBatch) {
  const zone = getRow(db, "storage_zones", input.zone_id);
  const category = getRow(db, "food_categories", input.food_category_id);
  if (!canAssignItem(zone, previous?.zone_id)) throw new Error("所选存储分区已归档");
  if (!canAssignItem(category, previous?.food_category_id)) throw new Error("所选食材小类已归档");
  requireDate(input.inbound_date);
  const cost = input.cost_cents ?? null;
  return { name: requireName(input.name), zone_id: zone.id, food_category_id: category.id,
    inbound_date: input.inbound_date, ...shelfDates(input), count_unit: stockText(input.count_unit),
    cost_cents: cost === null ? null : requireInteger(cost, "成本（分）", 0), note: stockText(input.note) };
}

type MovementInput = Pick<InventoryMovement, "action" | "batch_id" | "date" | "weight_delta_g" | "count_delta" |
  "related_zone_id" | "note"> & Partial<Pick<InventoryMovement, "related_batch_id" | "waste_cost_cents">>;

function recordMovement(db: LedgerDatabase, movement: MovementInput): void {
  saveRow(db, "inventory_movements", { related_batch_id: null, waste_cost_cents: null, ...movement,
    created_at: new Date().toISOString() });
}

/** Both inbound entry points call this inside their owning SQLite transaction. */
export function insertInboundBatch(db: LedgerDatabase, input: InventoryItemInput, transactionId: number | null): InventoryBatch {
  const fields = metadata(db, input);
  const weight = requireInteger(input.weight_g, "入库重量（克）", 1);
  const count = input.count ?? null;
  if (count !== null) requireInteger(count, "入库份数", 1);
  const now = new Date().toISOString();
  const batch = saveRow(db, "inventory_batches", { ...fields, initial_weight_g: weight, remaining_weight_g: weight,
    initial_count: count, remaining_count: count, transaction_id: transactionId, created_at: now, updated_at: now });
  recordMovement(db, { batch_id: batch.id, action: "inbound", date: batch.inbound_date, weight_delta_g: weight,
    count_delta: count, related_zone_id: batch.zone_id, note: batch.note });
  return batch;
}

function recordTransfer(db: LedgerDatabase, source: InventoryBatch, destination: InventoryBatch,
  weight: number, count: number | null, date: string, note: string): void {
  recordMovement(db, { batch_id: source.id, action: "transfer_out", weight_delta_g: -weight,
    count_delta: count === null ? null : -count, related_batch_id: destination.id, related_zone_id: destination.zone_id, date, note });
  recordMovement(db, { batch_id: destination.id, action: "transfer_in", weight_delta_g: weight,
    count_delta: count, related_batch_id: source.id, related_zone_id: source.zone_id, date, note });
}

function takePortion(batch: InventoryBatch, input: InventoryConsumeInput | InventoryDiscardInput | InventoryTransferInput, all = false) {
  if (batch.status !== "active") throw new Error("该批次已结清");
  requireBoolean(all);
  const weight = all ? batch.remaining_weight_g : requireInteger(input.weight_g!, "操作重量（克）", 1, batch.remaining_weight_g);
  const whole = weight === batch.remaining_weight_g;
  if (input.count !== undefined) {
    if (batch.remaining_count === null) throw new Error("该批次未登记份数");
    requireInteger(input.count, "操作份数", 1, batch.remaining_count);
    if (whole && input.count !== batch.remaining_count) throw new Error("整批操作须包含全部剩余份数");
  }
  const date = input.date === undefined ? localDate() : input.date;
  requireDate(date);
  const count = whole ? batch.remaining_count : input.count ?? null;
  const remainingCount = batch.remaining_count === null ? null : batch.remaining_count - (count ?? 0);
  return { weight, whole, count, remainingCount, date, note: stockText(input.note) };
}

function withdraw(db: LedgerDatabase, id: number, input: InventoryConsumeInput | InventoryDiscardInput,
  action: "consume" | "discard", all?: boolean): InventoryBatch {
  return db.transaction(() => {
    const batch = getRow(db, "inventory_batches", id);
    const { weight, whole, count, remainingCount, date, note } = takePortion(batch, input, all);
    recordMovement(db, { action, batch_id: id, weight_delta_g: -weight, count_delta: count === null ? null : -count,
      related_zone_id: batch.zone_id, waste_cost_cents: action === "discard" ? inventoryPortionCost(batch, weight) : null, date, note });
    const now = new Date().toISOString();
    const closedStatus = action === "consume" ? "consumed" : "discarded";
    return saveRow(db, "inventory_batches", { remaining_weight_g: batch.remaining_weight_g - weight,
      remaining_count: remainingCount, status: whole ? closedStatus : "active",
      updated_at: now, closed_at: whole ? now : null }, id);
  });
}

function transfer(db: LedgerDatabase, id: number, input: InventoryTransferInput): InventoryBatch {
  return db.transaction(() => {
    const batch = getRow(db, "inventory_batches", id);
    const { weight, whole, count, remainingCount, date, note } = takePortion(batch, input);
    const target = getRow(db, "storage_zones", input.target_zone_id);
    if (target.is_archived) throw new Error("目标存储分区已归档");
    if (target.id === batch.zone_id) throw new Error("请选择不同的目标分区");
    const moved = { zone_id: target.id, ...shelfDates(input, batch), updated_at: new Date().toISOString() };
    if (whole) {
      const destination = saveRow(db, "inventory_batches", moved, id);
      recordTransfer(db, batch, destination, weight, count, date, note);
      return destination;
    }
    const cost = inventoryPortionCost(batch, weight);
    // Move the same proportion of cost and its weight basis. The inbound movement keeps the original receipt.
    saveRow(db, "inventory_batches", { initial_weight_g: batch.initial_weight_g - weight,
      remaining_weight_g: batch.remaining_weight_g - weight, remaining_count: remainingCount,
      cost_cents: batch.cost_cents === null ? null : batch.cost_cents - cost!, updated_at: moved.updated_at }, id);
    const child = saveRow(db, "inventory_batches", { ...moved, created_at: moved.updated_at,
      source_batch_id: id, transaction_id: batch.transaction_id, name: batch.name, food_category_id: batch.food_category_id,
      inbound_date: batch.inbound_date, count_unit: batch.count_unit, initial_weight_g: weight, remaining_weight_g: weight,
      initial_count: count, remaining_count: count, cost_cents: cost, note: batch.note });
    recordTransfer(db, batch, child, weight, count, date, note);
    return child;
  });
}

function editCounts(batch: InventoryBatch, input: InventoryBatchEditInput, weight: number) {
  const initial = input.initial_count === undefined ? batch.initial_count : input.initial_count;
  let remaining = input.remaining_count === undefined ? batch.remaining_count : input.remaining_count;
  if (input.remaining_count === undefined) {
    if (initial === null) remaining = null;
    else if (weight === 0) remaining = 0;
    else remaining ??= initial;
  }
  if (initial !== null) requireInteger(initial, "初始份数", 1);
  if ((initial === null) !== (remaining === null)) throw new Error("初始份数与剩余份数须同时设置或清空");
  if (remaining !== null) requireInteger(remaining, "剩余份数", 0, weight === 0 ? 0 : initial!);
  return { initial_count: initial, remaining_count: remaining };
}

function updateBatch(db: LedgerDatabase, id: number, input: InventoryBatchEditInput): InventoryBatch {
  return db.transaction(() => {
    const batch = getRow(db, "inventory_batches", id);
    // An omitted form field can cross the IPC bridge as undefined. Only explicit values replace stored data.
    const edited = { ...batch, ...Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) };
    const fields = metadata(db, edited, batch);
    const initial = requireInteger(edited.initial_weight_g, "初始重量（克）", 1);
    const weight = requireInteger(edited.remaining_weight_g, "剩余重量（克）", 0, initial);
    const counts = editCounts(batch, input, weight);
    const now = new Date().toISOString();
    const closedStatus = batch.status === "discarded" ? "discarded" : "consumed";
    const updated = saveRow(db, "inventory_batches", { ...fields, ...counts, initial_weight_g: initial, remaining_weight_g: weight,
      status: weight > 0 ? "active" : closedStatus, updated_at: now, closed_at: weight > 0 ? null : batch.closed_at ?? now }, id);
    const date = localDate();
    if (batch.zone_id !== updated.zone_id && batch.remaining_weight_g > 0) {
      recordTransfer(db, batch, updated, batch.remaining_weight_g, batch.remaining_count, date, fields.note);
    }
    if (initial !== batch.initial_weight_g || weight !== batch.remaining_weight_g ||
        counts.remaining_count !== batch.remaining_count || counts.initial_count !== batch.initial_count) {
      recordMovement(db, { batch_id: id, action: "adjust", weight_delta_g: weight - batch.remaining_weight_g,
        count_delta: counts.remaining_count === null && batch.remaining_count === null ? null :
          (counts.remaining_count ?? 0) - (batch.remaining_count ?? 0),
        related_zone_id: updated.zone_id, date, note: fields.note });
    }
    return updated;
  });
}

export function createInventoryStock(db: LedgerDatabase) {
  return {
    updateBatch: (id: number, input: InventoryBatchEditInput) => updateBatch(db, id, input),
    consume: (id: number, input: InventoryConsumeInput) => withdraw(db, id, input, "consume", input.consumeAll),
    discard: (id: number, input: InventoryDiscardInput) => withdraw(db, id, input, "discard", input.discardAll),
    transfer: (id: number, input: InventoryTransferInput) => transfer(db, id, input),
  };
}
