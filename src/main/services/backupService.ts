import type { Database, SqlValue } from "sql.js";
import { formatCents } from "../../shared/money";
import type { AiMessage, BackupAiProfile, BackupSnapshot, Budget, CommuteOccurrence, InventoryBatch, InventoryMovement,
  MortgagePayment, ProvidentFundAccount, ProvidentFundRecord, Transaction, TransactionDetail, TransactionFilter } from "../../shared/types";
import type { LedgerDatabase } from "../db/database";
import { seedInventoryCatalogs } from "../db/schema";
import { reportFromRow } from "./aiService";
import { readBackupReport, readBackupSnapshot } from "./backupValidation";
import { createCatalogService } from "./catalogService";
import { createCommuteService } from "./commuteService";
import { mortgagePlanFromRow, mortgagePosition, mortgagePrepaymentFromRow } from "./mortgageService";
import { getRow, type Tables } from "./records";
import { createRecurringService } from "./recurringService";
import { matchesCommuteDefaults, transactionDetailSelect, transactionWhere } from "./transactionQuery";

type SnapshotV4 = Extract<BackupSnapshot, { schemaVersion: 4 }>;
type BackupTable = keyof SnapshotV4["data"];
type ProfileIdentity = Pick<BackupAiProfile, "name" | "provider_preset" | "base_url" | "model">;
type LocalCredential = ProfileIdentity & { id: number; api_key_encrypted: string };
const tableOrder = ["members", "categories", "subtags", "recurring_templates", "transactions", "budgets",
  "household_profile", "ai_profiles", "ai_reports", "ai_messages", "commute_rules", "commute_occurrences", "calendar_overrides",
  "storage_zones", "food_categories", "inventory_batches", "inventory_movements",
  "provident_fund_accounts", "mortgage_plans", "provident_fund_records", "mortgage_payments", "mortgage_prepayments",
] as const satisfies readonly BackupTable[];

function csvField(text: string): string {
  return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
}

function identity(profile: ProfileIdentity): string {
  return JSON.stringify([profile.name, profile.provider_preset, profile.base_url, profile.model]);
}

function profilesWithLocalKeys(db: LedgerDatabase, profiles: BackupAiProfile[]) {
  const matches = new Map<string, { byId: Map<number, string>; sharedKey?: string }>();
  for (const row of db.query<LocalCredential>(`SELECT id, name, provider_preset, base_url, model, api_key_encrypted
    FROM ai_profiles ORDER BY id`)) {
    const key = identity(row);
    let group = matches.get(key);
    if (!group) {
      group = { byId: new Map(), sharedKey: row.api_key_encrypted };
      matches.set(key, group);
    }
    group.byId.set(row.id, row.api_key_encrypted);
    if (group.sharedKey !== row.api_key_encrypted) group.sharedKey = undefined;
  }
  return profiles.map((p) => {
    const group = matches.get(identity(p));
    // With conflicting keys for an identical configuration, only its original local ID disambiguates the account.
    return { ...p, api_key_encrypted: group?.byId.get(p.id) ?? group?.sharedKey ?? "" };
  });
}

// Rows are projections of the declared backup fields. No input-supplied property becomes an SQL identifier.
function insertRows(db: Database, table: BackupTable, rows: readonly Record<string, SqlValue | boolean>[]) {
  if (!rows.length) return;
  const fields = Object.keys(rows[0]!);
  const insert = db.prepare(`INSERT INTO ${table} (${fields.join(", ")}) VALUES (${fields.map(() => "?").join(", ")})`);
  try {
    for (const row of rows) {
      try {
        insert.run(fields.map((field) => typeof row[field] === "boolean" ? Number(row[field]) : row[field] as SqlValue));
      } catch (error) {
        const reason = error instanceof Error ? error.message : "";
        let message = "记录不符合账本约束";
        if (reason.includes("FOREIGN KEY")) message = "关联记录不存在，或分类、子标签与收支类型不匹配";
        if (reason.includes("UNIQUE")) message = "编号、名称或其他唯一记录重复";
        if (reason.includes("预算分类必须为支出")) message = "预算分类必须为支出";
        throw new Error(`备份无效（${table}，${row.id ?? row.date}）：${message}`);
      }
    }
  } finally { insert.free(); }
}

export function createBackupService(db: LedgerDatabase) {
  function buildTransactionsCsv(filter: TransactionFilter): string {
    const { where, params } = transactionWhere(filter);
    const rows = db.query<TransactionDetail>(transactionDetailSelect + where + " ORDER BY t.date DESC, t.id DESC", params);
    const lines = ["日期,类型,大类,子标签,家庭成员,金额(元),备注"];
    for (const row of rows) {
      lines.push([row.date, row.type === "expense" ? "支出" : "收入", row.category_name, row.subtag_name,
        row.member_name, formatCents(row.amount_cents), row.note].map(csvField).join(","));
    }
    return "\uFEFF" + lines.join("\r\n") + "\r\n";
  }

  function createBackupSnapshot(): SnapshotV4 {
    const catalog = createCatalogService(db);
    const commute = createCommuteService(db);
    const profiles = db.query<Omit<Tables["ai_profiles"], "api_key_encrypted">>(`SELECT
      id, name, provider_preset, base_url, model, is_active, created_at, updated_at FROM ai_profiles ORDER BY id`);
    return {
      schemaVersion: 4, exportedAt: new Date().toISOString(),
      data: {
        members: catalog.members.list(), categories: catalog.categories.list(), subtags: catalog.subtags.list(),
        transactions: db.query<Transaction>("SELECT * FROM transactions ORDER BY id"),
        recurring_templates: createRecurringService(db).list(), budgets: db.query<Budget>("SELECT * FROM budgets ORDER BY id"),
        household_profile: getRow(db, "household_profile", 1),
        ai_profiles: profiles.map((p) => ({ ...p, is_active: Boolean(p.is_active) })),
        ai_reports: db.query<Tables["ai_reports"]>("SELECT * FROM ai_reports ORDER BY id").map((row) =>
          readBackupReport(reportFromRow(row), "ai_reports." + row.id)),
        ai_messages: db.query<AiMessage>("SELECT * FROM ai_messages ORDER BY id"),
        commute_rules: commute.listRules(), calendar_overrides: commute.listOverrides(),
        commute_occurrences: db.query<CommuteOccurrence>("SELECT * FROM commute_occurrences ORDER BY id"),
        storage_zones: catalog.inventory.listZones(), food_categories: catalog.inventory.listFoodCategories(),
        inventory_batches: db.query<InventoryBatch>("SELECT * FROM inventory_batches ORDER BY id"),
        inventory_movements: db.query<InventoryMovement>("SELECT * FROM inventory_movements ORDER BY id"),
        provident_fund_accounts: db.query<ProvidentFundAccount>("SELECT * FROM provident_fund_accounts ORDER BY id"),
        provident_fund_records: db.query<ProvidentFundRecord>("SELECT * FROM provident_fund_records ORDER BY id"),
        mortgage_plans: db.query<Tables["mortgage_plans"]>("SELECT * FROM mortgage_plans ORDER BY id").map(mortgagePlanFromRow),
        mortgage_payments: db.query<MortgagePayment>("SELECT * FROM mortgage_payments ORDER BY id"),
        mortgage_prepayments: db.query<Tables["mortgage_prepayments"]>("SELECT * FROM mortgage_prepayments ORDER BY id").map(mortgagePrepaymentFromRow),
      },
    };
  }

  function restoreBackupSnapshot(raw: unknown): { safetyCopyPath: string } {
    const snapshot = readBackupSnapshot(raw, "备份");
    const { data } = snapshot;
    const commute = snapshot.schemaVersion === 1 ? { commute_rules: [], commute_occurrences: [], calendar_overrides: [] } : snapshot.data;
    const inventory = snapshot.schemaVersion === 3 || snapshot.schemaVersion === 4 ? snapshot.data : {
      storage_zones: [], food_categories: [], inventory_batches: [], inventory_movements: [],
    };
    const mortgage = snapshot.schemaVersion === 4 ? snapshot.data : {
      provident_fund_accounts: [], provident_fund_records: [], mortgage_plans: [], mortgage_payments: [], mortgage_prepayments: [],
    };
    const tables = {
      ...data, household_profile: [data.household_profile], ai_profiles: profilesWithLocalKeys(db, data.ai_profiles),
      commute_rules: commute.commute_rules.map(({ slot_labels, ...rule }) => ({ ...rule, slot_labels_json: JSON.stringify(slot_labels) })),
      commute_occurrences: commute.commute_occurrences, calendar_overrides: commute.calendar_overrides,
      storage_zones: inventory.storage_zones, food_categories: inventory.food_categories,
      inventory_batches: inventory.inventory_batches, inventory_movements: inventory.inventory_movements,
      provident_fund_accounts: mortgage.provident_fund_accounts, provident_fund_records: mortgage.provident_fund_records,
      mortgage_plans: mortgage.mortgage_plans, mortgage_payments: mortgage.mortgage_payments, mortgage_prepayments: mortgage.mortgage_prepayments,
      ai_reports: data.ai_reports.map(({ member_ids, context_snapshot, ...fields }) => ({
        ...fields, member_ids_json: JSON.stringify(member_ids), context_snapshot_json: JSON.stringify(context_snapshot),
      })),
    };
    return db.restore((candidate) => {
      for (const table of [...tableOrder].reverse()) candidate.run("DELETE FROM " + table);
      // Explicit ID inserts rebuild each AUTOINCREMENT sequence, including empty tables.
      candidate.run(`DELETE FROM sqlite_sequence WHERE name IN (${tableOrder.map(() => "?").join(", ")})`, [...tableOrder]);
      for (const table of tableOrder) insertRows(candidate, table, tables[table]);
      if (snapshot.schemaVersion < 3) seedInventoryCatalogs(candidate);
      // Parent batches may follow their children in the JSON array; validate the deferred reference after loading.
      if (candidate.exec("PRAGMA foreign_key_check(inventory_batches)").length) throw new Error("备份无效：食材批次关联不存在");
      if (candidate.exec(`SELECT 1 FROM inventory_batches b JOIN transactions t ON t.id = b.transaction_id
        WHERE t.type <> 'expense' LIMIT 1`).length) throw new Error("备份无效：食材批次必须关联支出账单");
      const unbalancedStock = candidate.exec(`SELECT b.id FROM inventory_batches b
        LEFT JOIN inventory_movements m ON m.batch_id = b.id GROUP BY b.id
        HAVING COUNT(m.id) = 0 OR SUM(m.weight_delta_g) <> b.remaining_weight_g
          OR COALESCE(SUM(m.count_delta), 0) <> COALESCE(b.remaining_count, 0) LIMIT 1`);
      if (unbalancedStock.length) throw new Error("备份无效：库存流水与批次剩余重量或份数不符");
      const invalidLink = candidate.exec(`SELECT o.id FROM commute_occurrences o JOIN transactions t ON t.id = o.transaction_id
        WHERE t.type <> 'expense' OR t.recurring_template_id IS NOT NULL OR t.recurring_period IS NOT NULL
          OR (o.status = 'auto' AND NOT (${matchesCommuteDefaults})) LIMIT 1`);
      if (invalidLink.length) throw new Error("备份无效：通勤班次与关联流水不符");
      // Generation publishes a whole day atomically, and even a skipped trip keeps its slot.
      const invalidSchedule = candidate.exec(`SELECT rule_id FROM commute_occurrences GROUP BY rule_id, date
        HAVING MIN(trips_per_day) <> MAX(trips_per_day) OR COUNT(*) <> MAX(trips_per_day) LIMIT 1`);
      if (invalidSchedule.length) throw new Error("备份无效：工作日通勤班次不完整或趟数不一致");
      const archivedRule = candidate.exec(`SELECT r.id FROM commute_rules r JOIN members m ON m.id = r.member_id
        JOIN categories c ON c.id = r.category_id JOIN subtags s ON s.id = r.subtag_id
        WHERE r.is_active = 1 AND (m.is_archived OR c.is_archived OR s.is_archived) LIMIT 1`);
      if (archivedRule.length) throw new Error("备份无效：启用的通勤计划包含已归档项目");
      const invalidFundBalance = candidate.exec(`WITH postings AS (
        SELECT balance_after_cents, amount_cents,
          LAG(balance_after_cents, 1, 0) OVER (PARTITION BY account_id ORDER BY id) AS previous_balance
        FROM provident_fund_records
      ) SELECT 1 FROM postings WHERE balance_after_cents - previous_balance <> amount_cents
      UNION ALL SELECT 1 FROM provident_fund_accounts a WHERE a.balance_cents <> COALESCE(
        (SELECT balance_after_cents FROM provident_fund_records WHERE account_id = a.id ORDER BY id DESC LIMIT 1), 0)
      LIMIT 1`);
      if (invalidFundBalance.length) throw new Error("备份无效：公积金账户余额与入账流水不符");
      if (candidate.exec(`SELECT 1 FROM transactions WHERE type <> 'expense' AND
        (id IN (SELECT transaction_id FROM mortgage_payments) OR id IN (SELECT transaction_id FROM mortgage_prepayments)) LIMIT 1`).length) {
        throw new Error("备份无效：房贷必须关联支出账单");
      }
      for (const plan of mortgage.mortgage_plans) {
        const ordered = (a: { month: string; id: number }, b: { month: string; id: number }) => a.month.localeCompare(b.month) || a.id - b.id;
        try {
          const position = mortgagePosition(plan, mortgage.mortgage_payments.filter((p) => p.mortgage_id === plan.id).sort(ordered),
            mortgage.mortgage_prepayments.filter((p) => p.mortgage_id === plan.id).sort(ordered));
          if ((plan.mode === "paid_off") !== (position.remainingPrincipalCents === 0)) throw new Error("还清状态与剩余本金不符");
        } catch (error) { throw new Error(`备份无效（mortgage_plans，${plan.id}）：${(error as Error).message}`); }
      }
    });
  }

  return { buildTransactionsCsv, createBackupSnapshot, restoreBackupSnapshot };
}
