import { clampDayOfMonth, localDate } from "../../shared/date";
import type { RecurringTemplate, RecurringTemplateInput, Transaction } from "../../shared/types";
import type { LedgerDatabase } from "../db/database";
import { deleteRow, entryFields, getRow, requireBoolean, requireDate, requireMonth, requireName, saveRow, validateEntry, type Tables } from "./records";
import { insertTransactions, type NewTransaction } from "./transactionService";

function template(row: Tables["recurring_templates"]): RecurringTemplate {
  return { ...row, auto_generate: Boolean(row.auto_generate), is_active: Boolean(row.is_active) };
}

function nextMonth(month: string): string {
  const year = Number(month.slice(0, 4));
  const number = Number(month.slice(5));
  if (number === 12) return String(year + 1).padStart(4, "0") + "-01";
  return month.slice(0, 5) + String(number + 1).padStart(2, "0");
}

export function createRecurringService(db: LedgerDatabase) {
  return {
    list(): RecurringTemplate[] {
      return db.query<Tables["recurring_templates"]>("SELECT * FROM recurring_templates ORDER BY day_of_month, id").map(template);
    },
    save(input: RecurringTemplateInput, id?: number): RecurringTemplate {
      const name = requireName(input.name);
      requireBoolean(input.is_active);
      requireBoolean(input.auto_generate);
      requireMonth(input.start_month);
      if (!Number.isInteger(input.day_of_month) || input.day_of_month < 1 || input.day_of_month > 31) {
        throw new Error("每月记账日必须为 1 至 31 之间的整数");
      }
      const current = id === undefined ? undefined : getRow(db, "recurring_templates", id);
      validateEntry(db, input, input.is_active ? undefined : current);
      const now = new Date().toISOString();
      return template(saveRow(db, "recurring_templates", {
        ...entryFields(input), name, day_of_month: input.day_of_month, start_month: input.start_month,
        auto_generate: Number(input.auto_generate), is_active: Number(input.is_active), updated_at: now,
        ...(current ? {} : { created_at: now }),
      }, id));
    },
    setActive(id: number, active: boolean): void {
      requireBoolean(active);
      const current = getRow(db, "recurring_templates", id);
      if (active) validateEntry(db, current);
      saveRow(db, "recurring_templates", { is_active: Number(active), updated_at: new Date().toISOString() }, id);
    },
    remove: (id: number) => deleteRow(db, "recurring_templates", id),
    record(id: number, date: string): Transaction {
      requireDate(date);
      const current = getRow(db, "recurring_templates", id);
      validateEntry(db, current);
      return insertTransactions(db, [{ ...current, date, recurring_template_id: id, recurring_period: null }])[0]!;
    },
    runAutoGeneration(todayDate = localDate()): Transaction[] {
      requireDate(todayDate);
      const lastMonth = todayDate.slice(0, 7);
      const templates = db.query<Tables["recurring_templates"] & { unavailable: number }>(`SELECT r.*,
        (m.is_archived OR c.is_archived OR s.is_archived) AS unavailable FROM recurring_templates r
        JOIN members m ON m.id = r.member_id JOIN categories c ON c.id = r.category_id JOIN subtags s ON s.id = r.subtag_id
        WHERE r.is_active = 1 ORDER BY r.id`);
      // Older ledgers may have archived an assignment without pausing the template that uses it.
      const now = new Date().toISOString();
      db.writeRows("UPDATE recurring_templates SET is_active = 0, updated_at = ? WHERE id = ?",
        templates.filter((row) => row.unavailable).map((row) => [now, row.id]));
      const due: NewTransaction[] = [];
      for (const current of templates) {
        if (current.unavailable || !current.auto_generate || current.start_month > lastMonth) continue;
        const fields = entryFields(current);
        const periods = new Set(db.query<{ recurring_period: string }>(`SELECT recurring_period FROM transactions
          WHERE recurring_template_id = ? AND recurring_period IS NOT NULL`, [current.id]).map((row) => row.recurring_period));
        for (let month = current.start_month; ; month = nextMonth(month)) {
          const date = clampDayOfMonth(month, current.day_of_month);
          if (date <= todayDate && !periods.has(month)) {
            due.push({ ...fields, date, recurring_template_id: current.id, recurring_period: month });
          }
          if (month === lastMonth) break;
        }
      }
      return insertTransactions(db, due);
    },
  };
}
