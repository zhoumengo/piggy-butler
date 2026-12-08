import type { TransactionFilter } from "../../shared/types";
import { requireDate, requireId, requireType } from "./records";

export const transactionSums = `COALESCE(SUM(CASE WHEN t.type = 'expense' THEN t.amount_cents END), 0) AS expense_cents,
  COALESCE(SUM(CASE WHEN t.type = 'income' THEN t.amount_cents END), 0) AS income_cents`;

export const transactionJoins = ` FROM transactions t JOIN members m ON m.id = t.member_id
  JOIN categories c ON c.id = t.category_id JOIN subtags s ON s.id = t.subtag_id`;
export const transactionDetailColumns = `t.*, m.name AS member_name, m.color AS member_color,
  c.name AS category_name, s.name AS subtag_name`;
export const transactionDetailSelect = "SELECT " + transactionDetailColumns + transactionJoins;

/** Shared by ordinary edits and backup validation. Explicit quick adjustments can always be marked modified. */
export const matchesCommuteDefaults = `t.category_id = o.default_category_id AND t.subtag_id = o.default_subtag_id
  AND t.amount_cents = o.default_amount_cents AND t.note = o.default_note AND t.member_id = o.member_id AND t.date = o.date`;

/** Analytics and linked details use the same inclusive selection, including archived assignments. */
export function transactionWhere(query: TransactionFilter, typeRequired = false) {
  const conditions: string[] = [];
  const params: (string | number)[] = [];
  if (query.startDate !== undefined) {
    requireDate(query.startDate);
    conditions.push("t.date >= ?");
    params.push(query.startDate);
  }
  if (query.endDate !== undefined) {
    requireDate(query.endDate);
    conditions.push("t.date <= ?");
    params.push(query.endDate);
  }
  if (query.startDate && query.endDate && query.startDate > query.endDate) throw new Error("开始日期不能晚于结束日期");
  if (query.memberIds !== undefined && !Array.isArray(query.memberIds)) throw new Error("请选择有效的成员列表");
  if (query.memberIds?.length) {
    const memberIds = [...new Set(Array.from(query.memberIds, requireId))];
    conditions.push("t.member_id IN (SELECT value FROM json_each(?))");
    params.push(JSON.stringify(memberIds));
  }
  if (query.excludedCategoryIds !== undefined && !Array.isArray(query.excludedCategoryIds)) {
    throw new Error("请选择有效的排除分类列表");
  }
  if (query.excludedCategoryIds?.length) {
    const excludedIds = [...new Set(Array.from(query.excludedCategoryIds, requireId))];
    conditions.push("t.category_id NOT IN (SELECT value FROM json_each(?))");
    params.push(JSON.stringify(excludedIds));
  }
  if (query.type !== undefined || typeRequired) {
    requireType(query.type);
    conditions.push("t.type = ?");
    params.push(query.type);
  }
  if (query.categoryId !== undefined) {
    conditions.push("t.category_id = ?");
    params.push(requireId(query.categoryId));
  }
  if (query.subtagId !== undefined) {
    conditions.push("t.subtag_id = ?");
    params.push(requireId(query.subtagId));
  }
  if (query.keyword !== undefined && typeof query.keyword !== "string") throw new Error("关键词必须为文本");
  const keyword = query.keyword?.trim();
  if (keyword) {
    const fields = ["t.note", "c.name", "s.name", "m.name"];
    conditions.push("(" + fields.map((field) => `instr(lower(${field}), lower(?)) > 0`).join(" OR ") + ")");
    params.push(...fields.map(() => keyword));
  }
  return { where: conditions.length ? " WHERE " + conditions.join(" AND ") : "", params };
}
