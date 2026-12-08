import type {
  AiReport, BackupAiProfile, Budget, Category, CommuteOccurrence, CommuteRule, EntryFields, EntryType,
  FoodCategory, HouseholdProfile, InventoryBatch, InventoryMovement, Member, MortgagePayment, MortgagePlan, MortgagePrepayment,
  ProvidentFundAccount, ProvidentFundRecord, RecurringTemplate, StorageZone, Subtag, Transaction,
} from "../../shared/types";
import { isValidDate, isValidMonth } from "../../shared/date";
import { canAssignItem } from "../../shared/catalog";
import type { LedgerDatabase } from "../db/database";

type Stored<T, K extends keyof T> = Omit<T, K> & Record<K, number>;
export interface Tables {
  members: Stored<Member, "is_archived">;
  categories: Stored<Category, "is_archived">;
  subtags: Stored<Subtag, "is_archived">;
  transactions: Transaction;
  recurring_templates: Stored<RecurringTemplate, "auto_generate" | "is_active">;
  commute_rules: Omit<Stored<CommuteRule, "is_active">, "slot_labels"> & { slot_labels_json: string };
  commute_occurrences: CommuteOccurrence;
  storage_zones: Stored<StorageZone, "is_archived">;
  food_categories: Stored<FoodCategory, "is_archived">;
  inventory_batches: InventoryBatch;
  inventory_movements: InventoryMovement;
  provident_fund_accounts: ProvidentFundAccount;
  provident_fund_records: ProvidentFundRecord;
  mortgage_plans: Stored<MortgagePlan, "use_fund_balance_offset">;
  mortgage_payments: MortgagePayment;
  mortgage_prepayments: Stored<MortgagePrepayment, "after_monthly_payment">;
  budgets: Budget;
  ai_profiles: Stored<BackupAiProfile, "is_active"> & { api_key_encrypted: string };
  household_profile: HouseholdProfile;
  ai_reports: Omit<Stored<AiReport, "include_full_details">, "member_ids" | "context_snapshot"> & {
    member_ids_json: string; context_snapshot_json: string;
  };
}

const labels: Record<keyof Tables, string> = {
  members: "成员", categories: "大类", subtags: "子标签", transactions: "账单",
  recurring_templates: "周期模板", budgets: "预算",
  commute_rules: "通勤计划", commute_occurrences: "通勤班次",
  storage_zones: "存储分区", food_categories: "食材小类", inventory_batches: "食材批次", inventory_movements: "库存流水",
  ai_profiles: "模型配置", household_profile: "家庭财务画像", ai_reports: "分析报告",
  provident_fund_accounts: "公积金账户", provident_fund_records: "公积金流水", mortgage_plans: "房贷方案",
  mortgage_payments: "房贷还款", mortgage_prepayments: "提前还款",
};

export function requireId(id: number): number {
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error("记录编号必须为正整数");
  return id;
}

export function getRow<K extends keyof Tables>(db: LedgerDatabase, table: K, id: number): Tables[K] {
  const [row] = db.query<Tables[K]>(`SELECT * FROM ${table} WHERE id = ?`, [requireId(id)]);
  if (!row) throw new Error(labels[table] + "不存在");
  return row;
}

// Column names come exclusively from service-owned field maps. IPC values are always bound.
export function saveRow<K extends keyof Tables>(db: LedgerDatabase, table: K,
  fields: Record<string, string | number | null>, id?: number): Tables[K] {
  const columns = Object.keys(fields);
  const values = Object.values(fields);
  const sql = id === undefined
    ? `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`
    : `UPDATE ${table} SET ${columns.map((key) => key + " = ?").join(", ")} WHERE id = ?`;
  if (id !== undefined) values.push(requireId(id));
  const [row] = db.writeRows<Tables[K]>(sql + " RETURNING *", [values]);
  if (!row) throw new Error(labels[table] + "不存在");
  return row;
}

export function deleteRow(db: LedgerDatabase, table: keyof Tables, id: number): void {
  const rows = db.writeRows(`DELETE FROM ${table} WHERE id = ? RETURNING id`, [[requireId(id)]]);
  if (!rows.length) throw new Error(labels[table] + "不存在");
}

export function requireName(value: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error("名称不能为空");
  return value.trim();
}

export function requireType(type: unknown): asserts type is EntryType {
  if (type !== "expense" && type !== "income") throw new Error("请选择支出或收入");
}

export function requireAmount(cents: number): void {
  if (!Number.isSafeInteger(cents) || cents <= 0) throw new Error("金额必须为可精确表示的正整数分");
}

export function requireSafeTotal(cents: number): number {
  if (!Number.isSafeInteger(cents)) throw new Error("汇总金额超出可精确表示的范围");
  return cents;
}

export function requireInteger(value: number, label: string, minimum: number, maximum = Number.MAX_SAFE_INTEGER): number {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${label}必须是 ${minimum} 至 ${maximum} 之间的整数`);
  }
  return value;
}

export function requireDate(date: string): void {
  if (!isValidDate(date)) throw new Error("请输入有效的公历日期（YYYY-MM-DD）");
}

export function requireMonth(month: string): void {
  if (!isValidMonth(month)) throw new Error("请输入有效的月份（YYYY-MM）");
}

export function requireBoolean(value: boolean): void {
  if (typeof value !== "boolean") throw new Error("启停状态必须为布尔值");
}

export function validateEntry(db: LedgerDatabase, input: EntryFields, previous?: EntryFields): void {
  requireType(input.type);
  requireAmount(input.amount_cents);
  if (typeof input.note !== "string") throw new Error("备注必须为文本");
  const category = getRow(db, "categories", input.category_id);
  const subtag = getRow(db, "subtags", input.subtag_id);
  const member = getRow(db, "members", input.member_id);
  if (category.type !== input.type) throw new Error("大类与收支类型不匹配");
  if (subtag.category_id !== category.id) throw new Error("子标签不属于所选大类");
  if (!canAssignItem(category, previous?.category_id)) throw new Error("所选大类已归档");
  if (!canAssignItem(subtag, previous?.subtag_id, category)) {
    throw new Error(category.is_archived ? "大类已归档，只能保留原子标签" : "所选子标签已归档");
  }
  if (!canAssignItem(member, previous?.member_id)) throw new Error("所选成员已归档");
}

export function entryFields({ type, amount_cents, category_id, subtag_id, member_id, note }: EntryFields) {
  return { type, amount_cents, category_id, subtag_id, member_id, note };
}
