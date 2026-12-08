import type { CommuteLink, Transaction, TransactionDetail, TransactionInput, TransactionPage, TransactionQuery,
  TransactionWithInventoryInput, TransactionWithInventoryResult } from "../../shared/types";
import type { LedgerDatabase } from "../db/database";
import { insertInboundBatch } from "./inventoryStock";
import { deleteRow, entryFields, getRow, requireDate, requireSafeTotal, saveRow, validateEntry } from "./records";
import { matchesCommuteDefaults, transactionDetailColumns, transactionJoins, transactionSums, transactionWhere } from "./transactionQuery";

export type NewTransaction = TransactionInput & Pick<Transaction, "recurring_template_id" | "recurring_period">;

/** Callers validate a new entry or its active template before writing. A catch-up batch is one disk commit. */
export function insertTransactions(db: LedgerDatabase, entries: NewTransaction[]): Transaction[] {
  const now = new Date().toISOString();
  return db.writeRows<Transaction>(`INSERT INTO transactions
    (type, date, amount_cents, category_id, subtag_id, member_id, note, recurring_template_id, recurring_period, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`, entries.map((e) => [
      e.type, e.date, e.amount_cents, e.category_id, e.subtag_id, e.member_id, e.note,
      e.recurring_template_id, e.recurring_period, now, now,
    ]));
}

export function createTransactionService(db: LedgerDatabase) {
  function save(input: TransactionInput, id?: number): Transaction {
    requireDate(input.date);
    validateEntry(db, input, id === undefined ? undefined : getRow(db, "transactions", id));
    if (id === undefined) {
      return insertTransactions(db, [{ ...input, recurring_template_id: null, recurring_period: null }])[0]!;
    }
    if (input.type !== "expense") {
      if (db.query("SELECT 1 FROM commute_occurrences WHERE transaction_id = ?", [id]).length) throw new Error("通勤账单必须为支出");
      if (db.query("SELECT 1 FROM inventory_batches WHERE transaction_id = ? LIMIT 1", [id]).length) throw new Error("关联食材入库的账单必须为支出");
      if (db.query(`SELECT 1 FROM mortgage_payments WHERE transaction_id = ?
        UNION ALL SELECT 1 FROM mortgage_prepayments WHERE transaction_id = ? LIMIT 1`, [id, id]).length) {
        throw new Error("关联房贷还款的账单必须为支出");
      }
    }
    return db.transaction(() => {
      const updated_at = new Date().toISOString();
      const row = saveRow(db, "transactions", { ...entryFields(input), date: input.date, updated_at }, id);
      db.run(`UPDATE commute_occurrences AS o SET status = CASE WHEN ${matchesCommuteDefaults} THEN 'auto' ELSE 'modified' END,
        updated_at = ? FROM transactions t WHERE t.id = ? AND o.transaction_id = t.id`, [updated_at, id]);
      return row;
    });
  }

  return {
    list(query: TransactionQuery): TransactionPage {
      const { page, pageSize } = query;
      const offset = (page - 1) * pageSize;
      if (![page, pageSize].every((n) => Number.isSafeInteger(n) && n > 0) || !Number.isSafeInteger(offset)) {
        throw new Error("页码和每页笔数必须为有效正整数");
      }
      const { where, params } = transactionWhere(query);
      const [totals] = db.query<Pick<TransactionPage, "total" | "expense_cents" | "income_cents">>(
        `SELECT COUNT(*) AS total, ${transactionSums}` + transactionJoins + where, params);
      requireSafeTotal(totals!.expense_cents);
      requireSafeTotal(totals!.income_cents);
      const rows = db.query<TransactionDetail & Omit<CommuteLink, "occurrence_id"> & { occurrence_id: number | null }>(
        `SELECT ${transactionDetailColumns}, o.id AS occurrence_id, o.slot_label, o.status, o.default_amount_cents,
          ds.name AS default_subtag_name ${transactionJoins}
          LEFT JOIN commute_occurrences o ON o.transaction_id = t.id LEFT JOIN subtags ds ON ds.id = o.default_subtag_id`
          + where + " ORDER BY t.date DESC, t.id DESC LIMIT ? OFFSET ?", [...params, pageSize, offset]);
      const items = rows.map(({ occurrence_id, slot_label, status, default_amount_cents, default_subtag_name, ...row }) =>
        occurrence_id === null ? row : { ...row, commute: { occurrence_id, slot_label, status, default_amount_cents, default_subtag_name } });
      return { items, page, pageSize, ...totals! };
    },
    save,
    saveWithInventory(input: TransactionWithInventoryInput): TransactionWithInventoryResult {
      if (input.transaction.type !== "expense") throw new Error("只有支出账单可以联动入库");
      if (!Array.isArray(input.items) || !input.items.length) throw new Error("请至少录入一件食材");
      return db.transaction(() => {
        const transaction = save(input.transaction);
        const batches = Array.from(input.items, (item) => insertInboundBatch(db, item, transaction.id));
        return { transaction, batches };
      });
    },
    remove(id: number): void {
      db.transaction(() => {
        db.run("UPDATE commute_occurrences SET status = 'skipped', transaction_id = NULL, updated_at = ? WHERE transaction_id = ?",
          [new Date().toISOString(), id]);
        deleteRow(db, "transactions", id);
      });
    },
  };
}
