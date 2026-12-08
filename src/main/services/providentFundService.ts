import { localDate } from "../../shared/date";
import type { MonthlyFundCredit } from "../../shared/mortgage";
import type { ProvidentFundAccount, ProvidentFundAccountDetail, ProvidentFundAccountInput,
  ProvidentFundContributionInput, ProvidentFundRecord } from "../../shared/types";
import type { LedgerDatabase } from "../db/database";
import { deleteRow, getRow, requireId, requireInteger, requireMonth, requireSafeTotal, saveRow } from "./records";

type MonthFilter = "month = ?" | "month >= ?";

// Group by account first so its default monthly deposit is replaced exactly once.
function monthlyActivity(monthFilter: MonthFilter) {
  return `SELECT account_id, month,
    MAX(CASE WHEN record_type = 'contribution' THEN amount_cents END) AS contributed,
    SUM(CASE WHEN record_type IN ('withdraw','mortgage_offset','prepayment_offset') THEN -amount_cents ELSE 0 END) AS withdrawn
    FROM provident_fund_records WHERE ${monthFilter} AND record_type <> 'adjust' GROUP BY account_id, month`;
}

export function createProvidentFundService(db: LedgerDatabase) {
  function fundTotals() {
    const [row] = db.query<{ monthly: number; balance: number }>(`SELECT
      COALESCE(SUM(a.monthly_contribution_cents) FILTER (WHERE m.is_archived = 0), 0) AS monthly,
      COALESCE(SUM(a.balance_cents), 0) AS balance FROM provident_fund_accounts a JOIN members m ON m.id = a.member_id`);
    return { monthlyContributionCents: requireSafeTotal(row!.monthly), totalFundBalanceCents: requireSafeTotal(row!.balance) };
  }

  function postedCredits(from: string, monthFilter: MonthFilter = "month >= ?") {
    // A payment consumes monthly allowance even if the bank debit was reconciled separately.
    // Keep every real account debit (including deleted loans) and add only its unmatched payment share.
    const rows = db.query<Required<MonthlyFundCredit> & { month: string }>(`
      WITH activity(month, recorded_default, contributed, withdrawn, reconciled) AS (
        SELECT r.month, CASE WHEN r.contributed IS NOT NULL AND m.is_archived = 0 THEN a.monthly_contribution_cents ELSE 0 END,
          COALESCE(r.contributed, 0), r.withdrawn, 0
        FROM (${monthlyActivity(monthFilter)}) r JOIN provident_fund_accounts a ON a.id = r.account_id
        JOIN members m ON m.id = a.member_id
        UNION ALL
        SELECT p.month, 0, 0, 0, MAX(0, p.fund_offset_cents - COALESCE((
          SELECT SUM(-f.amount_cents) FROM provident_fund_records f WHERE f.record_type = 'mortgage_offset'
            AND f.related_mortgage_id = p.mortgage_id AND f.month = p.month
        ), 0)) FROM mortgage_payments p WHERE ${monthFilter} AND p.fund_offset_cents > 0
      )
      SELECT month, SUM(recorded_default) AS recordedDefaultCents, SUM(contributed) AS contributedCents,
        SUM(withdrawn) AS withdrawnCents, SUM(reconciled) AS reconciledOffsetCents FROM activity GROUP BY month`, [from, from]);
    return new Map(rows.map((r) => [r.month, { recordedDefaultCents: requireSafeTotal(r.recordedDefaultCents),
      contributedCents: requireSafeTotal(r.contributedCents), withdrawnCents: requireSafeTotal(r.withdrawnCents),
      reconciledOffsetCents: requireSafeTotal(r.reconciledOffsetCents) }]));
  }
  function getFundCredit(month: string) {
    requireMonth(month);
    return postedCredits(month, "month = ?").get(month) ?? null;
  }

  function listFundAccounts(): ProvidentFundAccountDetail[] {
    return db.query<Omit<ProvidentFundAccountDetail, "member_is_archived"> & { member_is_archived: number }>(`
      SELECT a.*, m.name AS member_name, m.color AS member_color, m.is_archived AS member_is_archived,
        (SELECT MAX(month) FROM provident_fund_records WHERE account_id = a.id AND record_type = 'contribution') AS latest_contribution_month
      FROM provident_fund_accounts a JOIN members m ON m.id = a.member_id ORDER BY m.sort_order, a.id`)
      .map((a) => ({ ...a, member_is_archived: Boolean(a.member_is_archived) }));
  }

  function saveFundAccount(input: ProvidentFundAccountInput): ProvidentFundAccount {
    return db.transaction(() => {
      const member = getRow(db, "members", input.member_id);
      const old = db.query<ProvidentFundAccount>("SELECT * FROM provident_fund_accounts WHERE member_id = ?", [member.id])[0];
      if (!old && member.is_archived) throw new Error("已归档成员不能新建公积金账户");
      const personal = requireInteger(input.personal_contribution_cents ?? old?.personal_contribution_cents ?? 0, "个人月缴存额", 0);
      const company = requireInteger(input.company_contribution_cents ?? old?.company_contribution_cents ?? 0, "单位月缴存额", 0);
      const combined = requireSafeTotal(personal + company);
      const editedBreakdown = input.personal_contribution_cents !== undefined || input.company_contribution_cents !== undefined;
      const monthly = requireInteger(input.monthly_contribution_cents ?? (editedBreakdown ? combined : old?.monthly_contribution_cents ?? 0), "月缴存额", 0);
      if (combined > 0 && monthly !== combined) throw new Error("月缴存额应等于个人与单位月缴存额之和");
      const balance = requireInteger(input.balance_cents, "公积金余额", 0);
      const now = new Date().toISOString();
      const account = saveRow(db, "provident_fund_accounts", { member_id: member.id, balance_cents: balance,
        monthly_contribution_cents: monthly, personal_contribution_cents: personal, company_contribution_cents: company,
        note: input.note ?? old?.note ?? "", updated_at: now }, old?.id);
      const delta = balance - (old?.balance_cents ?? 0);
      if (delta) saveRow(db, "provident_fund_records", { account_id: account.id, month: localDate().slice(0, 7),
        record_type: "adjust", amount_cents: delta, balance_after_cents: balance, related_mortgage_id: null,
        note: old ? "调整账户余额" : "期初余额", created_at: now });
      return account;
    });
  }

  function recordMonthlyContribution(input: ProvidentFundContributionInput): ProvidentFundRecord {
    requireMonth(input.month);
    return db.transaction(() => {
      const account = getRow(db, "provident_fund_accounts", input.account_id);
      const amount = requireInteger(input.amount_cents ?? account.monthly_contribution_cents, "实缴金额", 0);
      const old = db.query<ProvidentFundRecord>(`SELECT * FROM provident_fund_records
        WHERE account_id = ? AND month = ? AND record_type = 'contribution'`, [account.id, input.month])[0];
      const delta = amount - (old?.amount_cents ?? 0);
      const balance = requireSafeTotal(account.balance_cents + delta);
      if (balance < 0) throw new Error("更正实缴金额后公积金余额不足");
      const now = new Date().toISOString();
      db.run("UPDATE provident_fund_accounts SET balance_cents = ?, updated_at = ? WHERE id = ?", [balance, now, account.id]);
      if (old) {
        // IDs are posting order, including backdated months. Keep every affected running balance reconcilable.
        db.run("UPDATE provident_fund_records SET balance_after_cents = balance_after_cents + ? WHERE account_id = ? AND id >= ?",
          [delta, account.id, old.id]);
        return saveRow(db, "provident_fund_records", { amount_cents: amount, note: input.note ?? old.note }, old.id);
      }
      return saveRow(db, "provident_fund_records", { account_id: account.id, month: input.month, record_type: "contribution",
        amount_cents: amount, balance_after_cents: balance, related_mortgage_id: null, note: input.note ?? "", created_at: now });
    });
  }

  function quickRecordAllForMonth(month: string): number {
    requireMonth(month);
    return db.transaction(() => {
      const due = db.query<{ id: number }>(`SELECT a.id FROM provident_fund_accounts a JOIN members m ON m.id = a.member_id
        WHERE m.is_archived = 0 AND a.monthly_contribution_cents > 0 AND NOT EXISTS
          (SELECT 1 FROM provident_fund_records r WHERE r.account_id = a.id AND r.month = ? AND r.record_type = 'contribution')
        ORDER BY a.id`, [month]);
      for (const a of due) recordMonthlyContribution({ account_id: a.id, month });
      return due.length;
    });
  }

  function listFundRecords(query: { accountId?: number; limit?: number } = {}): ProvidentFundRecord[] {
    const params: number[] = [];
    if (query.accountId !== undefined) params.push(requireId(query.accountId));
    if (query.limit !== undefined) params.push(requireInteger(query.limit, "流水条数", 0));
    return db.query<ProvidentFundRecord>(`SELECT * FROM provident_fund_records ${query.accountId === undefined ? "" : "WHERE account_id = ?"}
      ORDER BY month DESC, id DESC ${query.limit === undefined ? "" : "LIMIT ?"}`, params);
  }

  /** The calling payment, individual debits and optional expense share the same outer transaction. */
  function deduct(amount: number, month: string, mortgageId: number, type: "mortgage_offset" | "prepayment_offset", note: string) {
    let left = amount;
    const now = new Date().toISOString();
    const rows = db.query<{ id: number; balance_cents: number; monthly_available: number }>(`SELECT a.id, a.balance_cents,
      MAX(0, COALESCE(r.contributed, CASE WHEN m.is_archived THEN 0 ELSE a.monthly_contribution_cents END) - COALESCE(r.withdrawn, 0)) AS monthly_available
      FROM provident_fund_accounts a JOIN members m ON m.id = a.member_id
      LEFT JOIN (${monthlyActivity("month = ?")}) r ON r.account_id = a.id WHERE a.balance_cents > 0 ORDER BY a.id`, [month]);
    // Use each account's monthly allowance before drawing savings. Each account gets one posted debit.
    const parts = rows.map((a) => {
      const part = type === "mortgage_offset" ? Math.min(left, a.balance_cents, a.monthly_available) : 0;
      left -= part;
      return { ...a, part };
    });
    for (const a of parts) {
      const extra = Math.min(left, a.balance_cents - a.part);
      const part = a.part + extra;
      if (!part) continue;
      left -= extra;
      const balance = a.balance_cents - part;
      db.run("UPDATE provident_fund_accounts SET balance_cents = ?, updated_at = ? WHERE id = ?", [balance, now, a.id]);
      saveRow(db, "provident_fund_records", { account_id: a.id, month, record_type: type, amount_cents: -part,
        balance_after_cents: balance, related_mortgage_id: mortgageId, note, created_at: now });
    }
    if (left) throw new Error("家庭公积金余额不足");
  }

  return { listFundAccounts, saveFundAccount, removeFundAccount: (id: number) => deleteRow(db, "provident_fund_accounts", id),
    recordMonthlyContribution, quickRecordAllForMonth, listFundRecords, fundTotals, postedCredits, getFundCredit, deduct };
}
