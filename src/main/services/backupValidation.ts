import { isValidDate, isValidMonth } from "../../shared/date";
import { aiProviderPresets } from "../../shared/presets";
import { aiContextLimits, type AiReport, type BackupSnapshot, type TransactionDetail } from "../../shared/types";
import { normalizeBaseUrl } from "./llmClient";
import { earliestCommuteDate } from "../../shared/workday";

type Reader<T> = (value: unknown, at: string) => T;

function invalid(at: string, reason: string): never {
  throw new Error(`备份无效（${at}）：${reason}`);
}

// Only declared fields are read and copied, including within frozen AI report contexts.
function object<S extends Record<string, Reader<unknown>>>(shape: S): Reader<{ [K in keyof S]: ReturnType<S[K]> }> {
  const fields = Object.entries(shape);
  return (value, at) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) invalid(at, "应为对象");
    const result: Record<string, unknown> = {};
    for (const [key, read] of fields) {
      const field = read((value as Record<string, unknown>)[key], at + "." + key);
      if (field !== undefined) result[key] = field;
    }
    return result as { [K in keyof S]: ReturnType<S[K]> };
  };
}

function list<T>(read: Reader<T>): Reader<T[]> {
  return (value, at) => Array.isArray(value)
    ? Array.from(value, (row, i) => read(row, `${at}[${i}]`)) : invalid(at, "应为数组");
}

function nullable<T>(read: Reader<T>): Reader<T | null> {
  return (value, at) => value === null ? null : read(value, at);
}

function optional<T>(read: Reader<T>): Reader<T | undefined> {
  return (value, at) => value === undefined ? undefined : read(value, at);
}

function check<T>(read: Reader<T>, test: (value: T) => boolean, message: string): Reader<T> {
  return (value, at) => {
    const result = read(value, at);
    return test(result) ? result : invalid(at, message);
  };
}

function choice<const T extends string>(values: readonly T[]): Reader<T> {
  return (value, at) => values.find((item) => item === value) ?? invalid(at, "取值不在允许范围内");
}

const text: Reader<string> = (v, at) => typeof v === "string" ? v : invalid(at, "应为文本");
const flag: Reader<boolean> = (v, at) => typeof v === "boolean" ? v : invalid(at, "应为布尔值");
const finite: Reader<number> = (v, at) => typeof v === "number" && Number.isFinite(v) ? v : invalid(at, "应为有限数值");
const integer = check(finite, Number.isSafeInteger, "应为可精确表示的整数");
const positive = check(integer, (n) => n > 0, "应为正整数");
const nonnegative = check(integer, (n) => n >= 0, "应为非负整数");
const name = check(text, (s) => Boolean(s.trim()), "名称不能为空");
const color = check(text, (s) => /^#[\da-f]{6}$/i.test(s), "颜色应为 #RRGGBB");
const date = check(text, isValidDate, "应为有效的公历日期");
const month = check(text, isValidMonth, "应为有效的年月");
const timestamp = check(text, (s) => isValidDate(s.slice(0, 10)) &&
  /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(s) &&
  Number.isFinite(Date.parse(s)), "应为有效的 ISO 时间戳");
const type = choice(["expense", "income"]);
const id = positive;
const catalog = { id, name, sort_order: integer, is_archived: flag };
const member = object({ ...catalog, color });
const timestamps = { created_at: timestamp, updated_at: timestamp };
const entry = { id, type, amount_cents: positive, category_id: id, subtag_id: id, member_id: id, note: text, ...timestamps };
const transaction = { ...entry, date, recurring_template_id: nullable(id), recurring_period: nullable(month) };
const detail = object({ ...transaction, member_name: name, member_color: color, category_name: name, subtag_name: name });
const budget = { id, month: check(text, (s) => s === "DEFAULT" || isValidMonth(s), "应为 DEFAULT 或有效年月"),
  category_id: nullable(id), amount_cents: positive };
const household = { members_desc: text, city: text, savings_goal: text, extra_context: text };
const one: Reader<1> = (v, at) => v === 1 ? 1 : invalid(at, "家庭画像必须且只能有一条，编号为 1");

const amounts = { expense_cents: nonnegative, income_cents: nonnegative, balance_cents: integer };
const memberAmount = object({ member_id: id, name, color, amount_cents: nonnegative });
const bar = { id, name, amount_cents: nonnegative, share: check(finite, (n) => n >= 0 && n <= 1, "占比超出范围"),
  byMember: list(memberAmount), transactionCount: optional(nonnegative) };
const progress = object({ ...budget, category_name: optional(nullable(text)), spent_cents: nonnegative,
  remaining_cents: integer, usageRatio: check(finite, (n) => n >= 0, "预算使用率不能为负"),
  status: choice(["normal", "warning", "over"]) });
const context = object({
  range: object({ startDate: date, endDate: date }), members: list(member), household: object(household),
  totals: object({ ...amounts, savingsRate: nullable(finite) }),
  budgets: list(object({ month, total: nullable(progress), categories: list(progress) })),
  expenseCategories: list(object({ ...bar, category_id: optional(id) })),
  expenseSubtags: list(object({ ...bar, category_id: id })),
  memberExpenses: list(memberAmount), trend: list(object({ month, ...amounts })),
  largestTransactions: list(detail), details: optional(list(detail)), detailsTruncated: flag,
});

const report = object({ id, title: text, start_date: date, end_date: date, member_ids: list(id), include_full_details: flag,
  profile_name: name, model_name: name, created_at: timestamp, report_markdown: text, context_snapshot: context });

export const readBackupReport: Reader<AiReport> = (value, at) => {
  const row = report(value, at);
  const snapshot = row.context_snapshot;
  if (row.start_date > row.end_date || snapshot.range.startDate !== row.start_date || snapshot.range.endDate !== row.end_date) {
    invalid(at, "报告与快照的日期范围不一致或起止日期颠倒");
  }
  if (row.include_full_details !== (snapshot.details !== undefined) || (snapshot.detailsTruncated && !row.include_full_details)) {
    invalid(at, "完整明细与报告选项不一致");
  }
  // Reports can outlive a member or a transaction. Their IDs belong to this frozen context.
  const members = new Set(snapshot.members.map((m) => m.id));
  const selected = new Set(row.member_ids);
  if (members.size !== snapshot.members.length || selected.size !== row.member_ids.length ||
      (selected.size > 0 && (selected.size !== members.size || row.member_ids.some((memberId) => !members.has(memberId))))) {
    invalid(at, "报告所选成员与历史快照不一致");
  }
  const outsideMembers = (m: { member_id: number }) => !members.has(m.member_id);
  const outsideRange = (t: TransactionDetail) => outsideMembers(t) || t.date < row.start_date || t.date > row.end_date;
  if (snapshot.memberExpenses.some(outsideMembers) ||
      [...snapshot.expenseCategories, ...snapshot.expenseSubtags].some((bar) => bar.byMember.some(outsideMembers))) {
    invalid(at, "历史汇总中包含所选范围外的成员");
  }
  if (snapshot.largestTransactions.length > aiContextLimits.largestTransactions ||
      snapshot.largestTransactions.some((t) => t.type !== "expense" || outsideRange(t))) {
    invalid(at, "大额账单超出报告所选的支出范围或笔数上限");
  }
  if (snapshot.details && (snapshot.details.length > aiContextLimits.details || snapshot.details.some(outsideRange))) {
    invalid(at, "完整明细超出报告所选范围或笔数上限");
  }
  const outsideMonth = (item: { month: string }) => item.month < row.start_date.slice(0, 7) || item.month > row.end_date.slice(0, 7);
  if (snapshot.budgets.some(outsideMonth) || snapshot.trend.some(outsideMonth)) invalid(at, "预算或趋势超出报告所选月份");
  return row;
};

const baseUrl: Reader<string> = (v, at) => {
  const url = text(v, at);
  try { normalizeBaseUrl(url); }
  catch { invalid(at, "模型服务地址无效"); }
  return url;
};

const envelope = object({
  schemaVersion: (v, at): 1 | 2 | 3 | 4 => v === 1 || v === 2 || v === 3 || v === 4 ? v : invalid(at, "不支持的备份版本，需要版本 1 至 4"),
  exportedAt: timestamp,
  data: (v) => v,
});

const commonTables = {
    members: list(member), categories: list(object({ ...catalog, type, color })),
    subtags: list(object({ ...catalog, category_id: id })),
    transactions: list(object(transaction)),
    recurring_templates: list(object({ ...entry, name, day_of_month: check(positive, (n) => n <= 31, "记账日应为 1 至 31"),
      auto_generate: flag, start_month: month, is_active: flag })),
    budgets: list(object(budget)),
    household_profile: object({ id: one, ...household, updated_at: timestamp }),
    ai_profiles: check(list(object({ id, name, provider_preset: choice(aiProviderPresets.map((p) => p.id)),
      base_url: baseUrl, model: name, is_active: flag, ...timestamps })),
      (profiles) => profiles.filter((p) => p.is_active).length <= 1, "最多允许一个默认模型"),
    ai_reports: list(readBackupReport),
    ai_messages: list(object({ id, report_id: id, role: choice(["user", "assistant"]), content: text, created_at: timestamp })),
};

const trips: Reader<1 | 2> = (v, at) => v === 1 || v === 2 ? v : invalid(at, "每天应为 1 或 2 趟");
const commuteTables = {
  commute_rules: list(check(object({ ...entry, type: choice(["expense"]), name, trips_per_day: trips,
    slot_labels: list(name), start_date: check(date, (d) => d >= earliestCommuteDate, "超出通勤起始日期范围"), is_active: flag }),
    (rule) => rule.slot_labels.length === rule.trips_per_day, "班次名称数量与每日趟数不符")),
  commute_occurrences: list(check(object({ id, rule_id: id, type: choice(["expense"]), member_id: id, date,
    trips_per_day: trips,
    slot_index: check(nonnegative, (n) => n <= 1, "班次序号应为 0 或 1"), slot_label: name,
    status: choice(["auto", "modified", "skipped"]), transaction_id: nullable(id),
    default_category_id: id, default_subtag_id: id, default_amount_cents: positive, default_note: text, ...timestamps }),
    (o) => (o.status === "skipped") === (o.transaction_id === null), "跳过状态与流水关联不符")),
  calendar_overrides: list(object({ date, day_type: choice(["workday", "holiday"]), note: text, updated_at: timestamp })),
};

const readV1 = object(commonTables);
const readV2 = object({ ...commonTables, ...commuteTables });
const inventoryTables = {
  storage_zones: check(list(object({ ...catalog, temp_type: choice(["chilled", "frozen", "deep_freeze", "ambient"]),
    expiry_warn_days: positive, best_before_warn_days: nonnegative })), (rows) => rows.some((z) => !z.is_archived), "须保留可用分区"),
  food_categories: check(list(object(catalog)), (rows) => rows.some((c) => !c.is_archived), "须保留可用食材小类"),
  inventory_batches: list(object({ id, name, zone_id: id, food_category_id: id, inbound_date: date,
    initial_weight_g: positive, remaining_weight_g: nonnegative, initial_count: nullable(positive), remaining_count: nullable(nonnegative),
    count_unit: text, best_before_date: nullable(date), expiry_date: nullable(date), cost_cents: nullable(nonnegative),
    transaction_id: nullable(id), source_batch_id: nullable(id), status: choice(["active", "consumed", "discarded"]),
    note: text, ...timestamps, closed_at: nullable(timestamp) })),
  inventory_movements: list(object({ id, batch_id: id, action: choice(["inbound", "consume", "discard", "transfer_out", "transfer_in", "adjust"]),
    date, weight_delta_g: integer, count_delta: nullable(integer), related_zone_id: nullable(id), related_batch_id: nullable(id),
    waste_cost_cents: nullable(nonnegative), note: text, created_at: timestamp })),
};
const readV3 = object({ ...commonTables, ...commuteTables, ...inventoryTables });
const payment = { id, mortgage_id: id, month, transaction_id: nullable(id), note: text, created_at: timestamp };
const readV4 = object({ ...commonTables, ...commuteTables, ...inventoryTables,
  provident_fund_accounts: list(object({ id, member_id: id, balance_cents: nonnegative, monthly_contribution_cents: nonnegative,
    personal_contribution_cents: nonnegative, company_contribution_cents: nonnegative, note: text, updated_at: timestamp })),
  provident_fund_records: list(object({ id, account_id: id, month, record_type: choice(["contribution", "adjust", "withdraw",
    "mortgage_offset", "prepayment_offset"]), amount_cents: integer, balance_after_cents: nonnegative, related_mortgage_id: nullable(id),
    note: text, created_at: timestamp })),
  mortgage_plans: list(object({ id, name, mode: choice(["plan", "active", "paid_off"]), loan_type: choice(["fund", "commercial", "combo"]),
    repayment_method: choice(["equal_installment", "equal_principal"]), start_month: nullable(month), use_fund_balance_offset: flag,
    house_price_cents: nonnegative, down_payment_cents: nonnegative, fund_principal_cents: nonnegative, fund_rate_milli_pct: nonnegative,
    fund_term_months: nonnegative, commercial_principal_cents: nonnegative, commercial_rate_milli_pct: nonnegative,
    commercial_term_months: nonnegative, note: text, ...timestamps })),
  mortgage_payments: list(object({ ...payment, total_payment_cents: nonnegative, principal_cents: nonnegative,
    interest_cents: nonnegative, fund_offset_cents: nonnegative, cash_paid_cents: nonnegative })),
  mortgage_prepayments: list(object({ ...payment, loan_leg: choice(["fund", "commercial"]), amount_cents: positive,
    strategy: choice(["shorten_term", "reduce_payment"]), funding_source: choice(["provident_fund", "cash"]), after_monthly_payment: flag })),
});

export function readBackupSnapshot(value: unknown, at: string) {
  const { schemaVersion, exportedAt, data } = envelope(value, at);
  if (schemaVersion === 1) return { schemaVersion, exportedAt, data: readV1(data, at + ".data") } satisfies BackupSnapshot;
  if (schemaVersion === 2) return { schemaVersion, exportedAt, data: readV2(data, at + ".data") } satisfies BackupSnapshot;
  if (schemaVersion === 3) return { schemaVersion, exportedAt, data: readV3(data, at + ".data") } satisfies BackupSnapshot;
  return { schemaVersion, exportedAt, data: readV4(data, at + ".data") } satisfies BackupSnapshot;
}
