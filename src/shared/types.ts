export type EntryType = "expense" | "income";
export type DateRangePreset = "本月" | "上月" | "近3个月" | "今年" | "全部";
export type ProviderPreset = "deepseek" | "qwen" | "kimi" | "openai" | "siliconflow" | "ollama" | "custom";

export interface DateRange {
  startDate?: string;
  endDate?: string;
}

export interface AnalyticsFilter extends DateRange {
  /** An omitted or empty selection includes every member. */
  memberIds?: number[];
  /** Optional category IDs hidden from dashboard summary, charts, and linked details. */
  excludedCategoryIds?: number[];
}

export interface TransactionFilter extends AnalyticsFilter {
  type?: EntryType;
  categoryId?: number;
  subtagId?: number;
  keyword?: string;
}

export interface TransactionQuery extends TransactionFilter {
  page: number;
  pageSize: number;
}

interface CatalogItem {
  id: number;
  name: string;
  sort_order: number;
  is_archived: boolean;
}

export interface Member extends CatalogItem {
  color: string;
}

export interface Category extends CatalogItem {
  type: EntryType;
  color: string;
}

export interface Subtag extends CatalogItem {
  category_id: number;
}

export type MemberInput = Pick<Member, "name" | "color" | "sort_order">;
export type CategoryInput = MemberInput & Pick<Category, "type">;
export type SubtagInput = Pick<Subtag, "category_id" | "name" | "sort_order">;
export type RemovalResult = "deleted" | "archived";

export interface EntryFields {
  type: EntryType;
  amount_cents: number;
  category_id: number;
  subtag_id: number;
  member_id: number;
  note: string;
}

interface Timestamps {
  created_at: string;
  updated_at: string;
}

export interface TransactionInput extends EntryFields {
  date: string;
}

export interface Transaction extends TransactionInput, Timestamps {
  id: number;
  recurring_template_id: number | null;
  recurring_period: string | null;
}

export interface TransactionDetail extends Transaction {
  member_name: string;
  member_color: string;
  category_name: string;
  subtag_name: string;
  commute?: CommuteLink;
}

export interface TransactionPage {
  items: TransactionDetail[];
  page: number;
  pageSize: number;
  total: number;
  /** Totals for the entire filtered selection, before pagination. */
  expense_cents: number;
  income_cents: number;
}

export type StorageTempType = "chilled" | "frozen" | "deep_freeze" | "ambient";

export interface StorageZone extends CatalogItem {
  temp_type: StorageTempType;
  expiry_warn_days: number;
  best_before_warn_days: number;
}

export type StorageZoneInput = Omit<StorageZone, "id" | "is_archived">;
export type FoodCategory = CatalogItem;
export type FoodCategoryInput = Pick<FoodCategory, "name" | "sort_order">;
export type InventoryBatchStatus = "active" | "consumed" | "discarded";
export type InventoryMovementAction = "inbound" | "consume" | "discard" | "transfer_out" | "transfer_in" | "adjust";
export type InventoryAlertLevel = "expired" | "expiring" | "best_before" | "fresh";

export interface InventoryBatch extends Timestamps {
  id: number;
  name: string;
  zone_id: number;
  food_category_id: number;
  inbound_date: string;
  /** Weight allocated to this batch, including grams used or discarded here. The receipt records the original delivery. */
  initial_weight_g: number;
  remaining_weight_g: number;
  initial_count: number | null;
  remaining_count: number | null;
  count_unit: string;
  best_before_date: string | null;
  expiry_date: string | null;
  cost_cents: number | null;
  transaction_id: number | null;
  source_batch_id: number | null;
  status: InventoryBatchStatus;
  note: string;
  closed_at: string | null;
}

export interface InventoryFreshness {
  storedDays: number;
  daysToExpiry: number | null;
  daysToBestBefore: number | null;
  alertLevel: InventoryAlertLevel;
  statusLabel: string;
  /** Lower ranks are more urgent. */
  urgencyRank: number;
}

export interface InventoryBatchDetail extends InventoryBatch, InventoryFreshness {
  zone_name: string;
  temp_type: StorageTempType;
  expiry_warn_days: number;
  best_before_warn_days: number;
  food_category_name: string;
}

export interface InventoryItemInput extends Pick<InventoryBatch, "name" | "zone_id" | "food_category_id" | "inbound_date"> {
  weight_g: number;
  count?: number | null;
  count_unit?: string;
  best_before_date?: string | null;
  expiry_date?: string | null;
  cost_cents?: number | null;
  note?: string;
}

export interface InventoryInboundInput extends InventoryItemInput {
  /** Omitted date, amount and note use the item's inbound date, cost and note. */
  recordExpense?: Pick<TransactionInput, "category_id" | "subtag_id" | "member_id"> &
    Partial<Pick<TransactionInput, "date" | "amount_cents" | "note">> & { type?: "expense" };
}

export type InventoryBatchEditInput = Partial<Pick<InventoryBatch, "name" | "zone_id" | "food_category_id" |
  "inbound_date" | "best_before_date" | "expiry_date" | "initial_weight_g" | "remaining_weight_g" |
  "initial_count" | "remaining_count" | "count_unit" | "cost_cents" | "note">>;

interface StockOperationInput {
  weight_g?: number;
  count?: number;
  date?: string;
  note?: string;
}

export interface InventoryConsumeInput extends StockOperationInput { consumeAll?: boolean }
export interface InventoryDiscardInput extends StockOperationInput { discardAll?: boolean }
export interface InventoryTransferInput extends StockOperationInput {
  weight_g: number;
  target_zone_id: number;
  /** Omit to inherit. Send null to clear the date. */
  best_before_date?: string | null;
  expiry_date?: string | null;
}

export interface InventoryMovement {
  id: number;
  batch_id: number;
  action: InventoryMovementAction;
  date: string;
  weight_delta_g: number;
  count_delta: number | null;
  related_zone_id: number | null;
  related_batch_id: number | null;
  /** Valuation at discard time, in integer cents. Null when the cost was unknown. */
  waste_cost_cents: number | null;
  note: string;
  created_at: string;
}

export interface InventoryMovementDetail extends InventoryMovement {
  batch_name: string;
  related_zone_name: string | null;
  related_batch_name: string | null;
}

export interface InventoryBatchFilter {
  zoneId?: number;
  foodCategoryId?: number;
  status?: InventoryBatchStatus | "all";
  alertLevel?: InventoryAlertLevel;
  keyword?: string;
  sortBy?: "urgency" | "stored_days" | "remaining_weight" | "inbound_date";
}

export interface InventorySummary {
  activeCount: number;
  alertCounts: Record<InventoryAlertLevel, number>;
  urgentCount: number;
  totalActiveWeightG: number;
  zones: { zoneId: number; zoneName: string; activeCount: number; totalWeightG: number }[];
  /** Inclusive 30-calendar-day window ending on the reference date. */
  consumedWeightG: number;
  discardedWeightG: number;
  estimatedWasteCents: number;
}

export interface InventoryAiAdviceResult {
  markdown: string;
  modelName: string;
  profileName: string;
  generatedAt: string;
  itemCount: number;
  urgentCount: number;
}

export interface TransactionWithInventoryInput {
  transaction: TransactionInput;
  items: InventoryItemInput[];
}

export interface TransactionWithInventoryResult {
  transaction: Transaction;
  batches: InventoryBatch[];
}

export interface RecurringTemplateInput extends EntryFields {
  name: string;
  day_of_month: number;
  auto_generate: boolean;
  start_month: string;
  is_active: boolean;
}

export interface RecurringTemplate extends RecurringTemplateInput, Timestamps {
  id: number;
}

export interface CommuteRuleInput extends Omit<EntryFields, "type"> {
  type?: "expense";
  name: string;
  trips_per_day: 1 | 2;
  start_date: string;
  is_active: boolean;
}

export interface CommuteRule extends CommuteRuleInput, Timestamps {
  id: number;
  type: "expense";
  slot_labels: string[];
}

export interface CommuteOccurrence extends Timestamps {
  id: number;
  type: "expense";
  rule_id: number;
  date: string;
  /** Number of slots scheduled when this workday was first recorded. */
  trips_per_day: 1 | 2;
  slot_index: number;
  slot_label: string;
  status: "auto" | "modified" | "skipped";
  transaction_id: number | null;
  /** Member assigned when this slot was generated. A rule can later change members. */
  member_id: number;
  default_category_id: number;
  default_subtag_id: number;
  default_amount_cents: number;
  default_note: string;
}

export interface CommuteLink {
  occurrence_id: number;
  slot_label: string;
  status: CommuteOccurrence["status"];
  default_subtag_name: string;
  default_amount_cents: number;
}

export interface CommuteOccurrenceDetail extends CommuteOccurrence {
  member_name: string;
  member_color: string;
  rule_name: string;
  default_subtag_name: string;
  category_id: number;
  subtag_id: number;
  subtag_name: string;
  amount_cents: number;
  note: string;
}

export interface CommuteAdjustInput {
  category_id: number;
  subtag_id: number;
  amount_cents: number;
  note?: string;
}

export interface CalendarOverrideInput {
  date: string;
  day_type: "workday" | "holiday";
  note?: string;
}

export interface CalendarOverride extends CalendarOverrideInput {
  note: string;
  updated_at: string;
}

export interface CalendarDayInfo {
  date: string;
  isWorkday: boolean;
  source: "override" | "holiday" | "makeup" | "weekday" | "weekend";
  label: string;
}

export interface CommuteDayView {
  date: string;
  dayInfo: CalendarDayInfo;
  hasActiveRules: boolean;
  items: CommuteOccurrenceDetail[];
}

export interface BudgetInput {
  /** DEFAULT or a calendar month (YYYY-MM). A null category represents the household total. */
  month: string;
  category_id: number | null;
  amount_cents: number;
}

export interface Budget extends BudgetInput {
  id: number;
}

export interface BudgetProgress extends Budget {
  category_name?: string | null;
  spent_cents: number;
  remaining_cents: number;
  usageRatio: number;
  status: "normal" | "warning" | "over";
}

export interface MonthlyBudgets {
  month: string;
  total: BudgetProgress | null;
  categories: BudgetProgress[];
}

export interface Totals {
  expense_cents: number;
  income_cents: number;
  balance_cents: number;
  savingsRate: number | null;
}

export interface MemberAmount {
  member_id: number;
  name: string;
  color: string;
  amount_cents: number;
}

export interface BreakdownBar {
  id: number;
  name: string;
  amount_cents: number;
  share: number;
  byMember: MemberAmount[];
}

export interface BreakdownQuery extends AnalyticsFilter {
  type: EntryType;
  /** Supplying a category drills down to its subtags. */
  categoryId?: number;
}

export interface MonthlyTrendPoint extends Omit<Totals, "savingsRate"> {
  month: string;
}

export interface MonthlyTrend {
  range: Required<DateRange>;
  expandedToSixMonths: boolean;
  months: MonthlyTrendPoint[];
}

export interface DashboardSummary {
  totals: Totals;
  budget: MonthlyBudgets | null;
  trend: MonthlyTrend;
}

export interface AiProviderPreset {
  id: ProviderPreset;
  name: string;
  base_url: string;
  model: string;
}

interface AiProfileFields {
  name: string;
  provider_preset: ProviderPreset;
  base_url: string;
  model: string;
  is_active: boolean;
}

export interface AiProfileInput extends AiProfileFields {
  /** Write-only. Omit to retain the existing key, or send an empty string to clear it. */
  apiKey?: string;
}

export interface BackupAiProfile extends AiProfileFields, Timestamps {
  id: number;
}

export interface AiProfile extends BackupAiProfile {
  hasApiKey: boolean;
  apiKeyMask: string;
}

export interface HouseholdProfileInput {
  members_desc: string;
  city: string;
  savings_goal: string;
  extra_context: string;
}

export interface HouseholdProfile extends HouseholdProfileInput {
  id: 1;
  updated_at: string;
}

export interface AiReportRequest extends Required<DateRange> {
  memberIds: number[];
  profileId: number;
  includeFullDetails: boolean;
}

export const aiContextLimits = { largestTransactions: 20, details: 500 } as const;

export interface AiAnalysisContext {
  range: Required<DateRange>;
  members: Member[];
  household: HouseholdProfileInput;
  totals: Totals;
  budgets: MonthlyBudgets[];
  expenseCategories: (BreakdownBar & { transactionCount?: number })[];
  expenseSubtags: (BreakdownBar & { category_id: number; transactionCount?: number })[];
  memberExpenses: MemberAmount[];
  trend: MonthlyTrendPoint[];
  largestTransactions: TransactionDetail[];
  details?: TransactionDetail[];
  detailsTruncated: boolean;
}

export interface AiReportSummary {
  id: number;
  title: string;
  start_date: string;
  end_date: string;
  member_ids: number[];
  include_full_details: boolean;
  profile_name: string;
  model_name: string;
  created_at: string;
}

export interface AiReport extends AiReportSummary {
  context_snapshot: AiAnalysisContext;
  report_markdown: string;
}

export interface AiMessage {
  id: number;
  report_id: number;
  role: "user" | "assistant";
  content: string;
  created_at: string;
}

export type LoanLeg = "fund" | "commercial";
export type LoanType = LoanLeg | "combo";
export type RepaymentMethod = "equal_installment" | "equal_principal";
export type MortgageMode = "plan" | "active" | "paid_off";
export type PrepaymentStrategy = "shorten_term" | "reduce_payment";
export type FundingSource = "provident_fund" | "cash";

export interface ProvidentFundAccount {
  id: number;
  member_id: number;
  balance_cents: number;
  monthly_contribution_cents: number;
  personal_contribution_cents: number;
  company_contribution_cents: number;
  note: string;
  updated_at: string;
}
export interface ProvidentFundAccountDetail extends ProvidentFundAccount {
  member_name: string;
  member_color: string;
  member_is_archived: boolean;
  latest_contribution_month: string | null;
}
export type ProvidentFundAccountInput = Pick<ProvidentFundAccount, "member_id" | "balance_cents"> &
  Partial<Pick<ProvidentFundAccount, "monthly_contribution_cents" | "personal_contribution_cents" | "company_contribution_cents" | "note">>;

export interface ProvidentFundRecord {
  id: number;
  account_id: number;
  month: string;
  record_type: "contribution" | "mortgage_offset" | "prepayment_offset" | "withdraw" | "adjust";
  /** Signed change in the account balance. */
  amount_cents: number;
  balance_after_cents: number;
  related_mortgage_id: number | null;
  note: string;
  created_at: string;
}
export interface ProvidentFundContributionInput {
  account_id: number;
  month: string;
  amount_cents?: number;
  note?: string;
}

export interface MortgagePlan extends Timestamps {
  id: number;
  name: string;
  mode: MortgageMode;
  loan_type: LoanType;
  house_price_cents: number;
  down_payment_cents: number;
  fund_principal_cents: number;
  fund_rate_milli_pct: number;
  fund_term_months: number;
  commercial_principal_cents: number;
  commercial_rate_milli_pct: number;
  commercial_term_months: number;
  repayment_method: RepaymentMethod;
  start_month: string | null;
  use_fund_balance_offset: boolean;
  note: string;
}
export type MortgagePlanInput = Pick<MortgagePlan, "name" | "mode" | "loan_type" | "repayment_method"> &
  Partial<Omit<MortgagePlan, "id" | "name" | "mode" | "loan_type" | "repayment_method" | keyof Timestamps>>;

export interface MortgagePayment {
  id: number;
  mortgage_id: number;
  month: string;
  total_payment_cents: number;
  principal_cents: number;
  interest_cents: number;
  fund_offset_cents: number;
  cash_paid_cents: number;
  transaction_id: number | null;
  note: string;
  created_at: string;
}
type MortgageExpense = boolean | Partial<Pick<TransactionInput, "category_id" | "subtag_id" | "member_id" | "date" | "note">>;
export type MortgagePaymentInput = Pick<MortgagePayment, "mortgage_id" | "month"> &
  Partial<Omit<MortgagePayment, "id" | "mortgage_id" | "month" | "created_at" | "transaction_id">> & {
    deductFundBalance?: boolean;
    syncCashExpense?: MortgageExpense;
  };

export interface MortgagePrepayment {
  id: number;
  mortgage_id: number;
  month: string;
  loan_leg: LoanLeg;
  amount_cents: number;
  strategy: PrepaymentStrategy;
  funding_source: FundingSource;
  /** Preserves the order of a lump sum and the regular installment posted in the same month. */
  after_monthly_payment: boolean;
  transaction_id: number | null;
  note: string;
  created_at: string;
}
export type MortgagePrepaymentInput = Pick<MortgagePrepayment, "mortgage_id" | "month" | "loan_leg" | "amount_cents" | "strategy" | "funding_source"> &
  { note?: string; syncCashExpense?: MortgageExpense };

export interface MortgageSimulationInput {
  month?: string;
  loanLeg: LoanLeg;
  amount_cents: number;
  /** A future forecast may assume installments. Posting uses only payments already recorded. */
  includeProjectedPayments?: boolean;
}

export interface MortgagePrepaymentTiming {
  /** Zero means before the first installment. A calendar month means just after that month's installment. */
  afterPeriod?: number;
  month?: string;
}
export interface ScheduledPrepayment extends MortgagePrepaymentTiming {
  amountCents: number;
  strategy: PrepaymentStrategy;
}
export interface LegInstallment {
  period: number;
  month: string | null;
  principal_cents: number;
  interest_cents: number;
  payment_cents: number;
  prepayment_cents: number;
  remaining_principal_cents: number;
}
export interface MortgageInstallment extends LegInstallment {
  fund: LegInstallment | null;
  commercial: LegInstallment | null;
  fund_offset_cents: number;
  cash_paid_cents: number;
  /** Historical payments record the offset, not a household balance snapshot. */
  fund_balance_cents: number | null;
}
export interface MortgageYear {
  year: number;
  principal_cents: number;
  interest_cents: number;
  payment_cents: number;
  prepayment_cents: number;
  fund_offset_cents: number;
  cash_paid_cents: number;
  remaining_principal_cents: number;
}
export interface MortgageMethodSummary {
  totalPrincipalCents: number;
  firstMonthPaymentCents: number;
  lastMonthPaymentCents: number;
  totalInterestCents: number;
  /** Includes all regular payments and lump sums. */
  totalPaymentCents: number;
  totalMonths: number;
}
export interface MortgageCalculationResult extends MortgageMethodSummary {
  firstMonthFundOffsetCents: number;
  firstMonthCashCents: number;
  openingPrepaymentCents: number;
  fundFullCoverageMonths: number | null;
  compareMethods: Record<RepaymentMethod, MortgageMethodSummary>;
  monthlySchedule: MortgageInstallment[];
  yearlySchedule: MortgageYear[];
}
export interface PrepaymentComparison {
  remainingMonthsBefore: number;
  remainingMonthsAfter: number;
  legRemainingMonthsBefore: number;
  legRemainingMonthsAfter: number;
  savedMonths: number;
  savedInterestCents: number;
  monthlyPaymentBeforeCents: number;
  monthlyPaymentAfterCents: number;
  monthlyReductionCents: number;
}
export interface PrepaymentSimulationResult {
  afterPeriod: number;
  loanLeg: LoanLeg;
  amountCents: number;
  shorten_term: PrepaymentComparison;
  reduce_payment: PrepaymentComparison;
}
export interface HouseholdPressureContext {
  startMonth: string;
  endMonth: string;
  months: string[];
  averageIncomeCents: number;
  averageExpenseCents: number;
  averageBalanceCents: number;
  monthlyContributionCents: number;
  totalFundBalanceCents: number;
}
export interface ActiveMortgageOverview {
  plan: MortgagePlan;
  calculation: MortgageCalculationResult;
  compareMethods: MortgageCalculationResult["compareMethods"];
  payments: MortgagePayment[];
  prepayments: MortgagePrepayment[];
  remainingPrincipalCents: number;
  remainingByLeg: Record<LoanLeg, number>;
  remainingMonths: number;
  remainingTermLabel: string;
  paidPrincipalCents: number;
  paidInterestCents: number;
  nextDueMonth: string | null;
  nextPaymentCents: number;
  estimatedFundOffsetCents: number;
  estimatedCashCents: number;
  paymentToIncomeRatio: number | null;
  cashToBalanceRatio: number | null;
}
export interface MortgageAiAdviceResult {
  markdown: string;
  modelName: string;
  profileName: string;
  generatedAt: string;
  planName: string;
}

interface BackupDataV1 {
  members: Member[];
  categories: Category[];
  subtags: Subtag[];
  transactions: Transaction[];
  recurring_templates: RecurringTemplate[];
  budgets: Budget[];
  household_profile: HouseholdProfile;
  ai_profiles: BackupAiProfile[];
  ai_reports: AiReport[];
  ai_messages: AiMessage[];
}

interface BackupDataV2 extends BackupDataV1 {
  commute_rules: CommuteRule[];
  commute_occurrences: CommuteOccurrence[];
  calendar_overrides: CalendarOverride[];
}

interface BackupDataV3 extends BackupDataV2 {
  storage_zones: StorageZone[]; food_categories: FoodCategory[];
  inventory_batches: InventoryBatch[]; inventory_movements: InventoryMovement[];
}
interface BackupDataV4 extends BackupDataV3 {
  provident_fund_accounts: ProvidentFundAccount[];
  provident_fund_records: ProvidentFundRecord[];
  mortgage_plans: MortgagePlan[];
  mortgage_payments: MortgagePayment[];
  mortgage_prepayments: MortgagePrepayment[];
}
export type BackupSnapshot = { exportedAt: string } & (
  { schemaVersion: 1; data: BackupDataV1 } | { schemaVersion: 2; data: BackupDataV2 } |
  { schemaVersion: 3; data: BackupDataV3 } | { schemaVersion: 4; data: BackupDataV4 }
);

export interface LedgerCounts {
  members: number;
  categories: number;
  subtags: number;
  transactions: number;
  recurringTemplates: number;
  budgets: number;
  aiProfiles: number;
  aiReports: number;
  aiMessages: number;
}

export interface AppMeta {
  version: string;
  dbPath: string;
  dataDir: string;
  ready: boolean;
  counts: LedgerCounts;
}

/** Desktop API exposed through the preload channel allowlist. */
export interface LedgerApi {
  getMeta(): Promise<AppMeta>;
  openDataDir(): Promise<void>;
  members: {
    list(): Promise<Member[]>;
    save(input: MemberInput, id?: number): Promise<Member>;
    remove(id: number): Promise<RemovalResult>;
    restore(id: number): Promise<Member>;
  };
  categories: {
    list(): Promise<Category[]>;
    save(input: CategoryInput, id?: number): Promise<Category>;
    remove(id: number): Promise<RemovalResult>;
    restore(id: number): Promise<Category>;
  };
  subtags: {
    list(categoryId?: number): Promise<Subtag[]>;
    save(input: SubtagInput, id?: number): Promise<Subtag>;
    remove(id: number): Promise<RemovalResult>;
    restore(id: number): Promise<Subtag>;
  };
  transactions: {
    list(query: TransactionQuery): Promise<TransactionPage>;
    save(input: TransactionInput, id?: number): Promise<Transaction>;
    saveWithInventory(input: TransactionWithInventoryInput): Promise<TransactionWithInventoryResult>;
    remove(id: number): Promise<void>;
    exportCsv(filter: TransactionFilter): Promise<string | null>;
  };
  inventory: {
    listZones(): Promise<StorageZone[]>;
    saveZone(input: StorageZoneInput, id?: number): Promise<StorageZone>;
    removeZone(id: number): Promise<RemovalResult>;
    restoreZone(id: number): Promise<StorageZone>;
    listFoodCategories(): Promise<FoodCategory[]>;
    saveFoodCategory(input: FoodCategoryInput, id?: number): Promise<FoodCategory>;
    removeFoodCategory(id: number): Promise<RemovalResult>;
    restoreFoodCategory(id: number): Promise<FoodCategory>;
    listBatches(filter?: InventoryBatchFilter): Promise<InventoryBatchDetail[]>;
    inbound(input: InventoryInboundInput): Promise<InventoryBatch>;
    updateBatch(id: number, input: InventoryBatchEditInput): Promise<InventoryBatch>;
    consume(id: number, input: InventoryConsumeInput): Promise<InventoryBatch>;
    discard(id: number, input: InventoryDiscardInput): Promise<InventoryBatch>;
    /** Returns the destination batch (the original ID for a whole transfer). */
    transfer(id: number, input: InventoryTransferInput): Promise<InventoryBatch>;
    removeBatch(id: number): Promise<void>;
    listMovements(query?: { batchId?: number; limit?: number }): Promise<InventoryMovementDetail[]>;
    summary(todayDate?: string): Promise<InventorySummary>;
    generateAiAdvice(profileId?: number, todayDate?: string): Promise<InventoryAiAdviceResult>;
  };
  mortgage: {
    listFundAccounts(): Promise<ProvidentFundAccountDetail[]>;
    getFundCredit(month: string): Promise<import("./mortgage").MonthlyFundCredit | null>;
    saveFundAccount(input: ProvidentFundAccountInput): Promise<ProvidentFundAccount>;
    removeFundAccount(id: number): Promise<void>;
    recordMonthlyContribution(input: ProvidentFundContributionInput): Promise<ProvidentFundRecord>;
    quickRecordAllForMonth(month: string): Promise<number>;
    listFundRecords(query?: { accountId?: number; limit?: number }): Promise<ProvidentFundRecord[]>;
    listPlans(): Promise<ActiveMortgageOverview[]>;
    savePlan(input: MortgagePlanInput, id?: number): Promise<MortgagePlan>;
    activatePlan(id: number, startMonth: string): Promise<MortgagePlan>;
    removePlan(id: number): Promise<void>;
    getPlanOverview(id: number): Promise<ActiveMortgageOverview>;
    simulatePlanPrepayment(id: number, input: MortgageSimulationInput): Promise<PrepaymentSimulationResult>;
    previewPayment(id: number, month: string): Promise<Pick<MortgagePayment,
      "total_payment_cents" | "principal_cents" | "interest_cents" | "fund_offset_cents" | "cash_paid_cents">>;
    recordPayment(input: MortgagePaymentInput): Promise<MortgagePayment>;
    recordPrepayment(input: MortgagePrepaymentInput): Promise<MortgagePrepayment>;
    getPressureContext(): Promise<HouseholdPressureContext>;
    generateAiAdvice(planId: number, profileId?: number): Promise<MortgageAiAdviceResult>;
  };
  recurring: {
    list(): Promise<RecurringTemplate[]>;
    save(input: RecurringTemplateInput, id?: number): Promise<RecurringTemplate>;
    setActive(id: number, active: boolean): Promise<void>;
    remove(id: number): Promise<void>;
    record(id: number, date: string): Promise<Transaction>;
  };
  commute: {
    listRules(): Promise<CommuteRule[]>;
    saveRule(input: CommuteRuleInput, id?: number): Promise<CommuteRule>;
    setRuleActive(id: number, active: boolean): Promise<void>;
    removeRule(id: number): Promise<void>;
    listOverrides(): Promise<CalendarOverride[]>;
    saveOverride(input: CalendarOverrideInput): Promise<void>;
    removeOverride(date: string): Promise<void>;
    listDay(date?: string): Promise<CommuteDayView>;
    getOccurrence(id: number): Promise<CommuteOccurrenceDetail>;
    adjustOccurrence(id: number, input: CommuteAdjustInput): Promise<void>;
    skipOccurrence(id: number): Promise<void>;
    restoreOccurrence(id: number): Promise<void>;
  };
  budgets: {
    list(month: string): Promise<Budget[]>;
    save(input: BudgetInput): Promise<Budget>;
    remove(id: number): Promise<void>;
    progress(month: string): Promise<MonthlyBudgets>;
  };
  analytics: {
    summary(filter: AnalyticsFilter): Promise<DashboardSummary>;
    breakdown(query: BreakdownQuery): Promise<BreakdownBar[]>;
  };
  ai: {
    listProfiles(): Promise<AiProfile[]>;
    saveProfile(input: AiProfileInput, id?: number): Promise<AiProfile>;
    removeProfile(id: number): Promise<void>;
    setActiveProfile(id: number): Promise<void>;
    testConnection(id: number): Promise<void>;
    getHousehold(): Promise<HouseholdProfile>;
    saveHousehold(input: HouseholdProfileInput): Promise<HouseholdProfile>;
    generateReport(input: AiReportRequest): Promise<AiReport>;
    listReports(): Promise<AiReportSummary[]>;
    getReport(id: number): Promise<{ report: AiReport; messages: AiMessage[] }>;
    removeReport(id: number): Promise<void>;
    followUp(reportId: number, content: string): Promise<AiMessage[]>;
  };
  backup: {
    export(): Promise<string | null>;
    restore(): Promise<{ safetyCopyPath: string } | null>;
  };
}

export type BootstrapLedgerApi = Pick<LedgerApi, "getMeta" | "openDataDir">;
export const appChannels = { getMeta: "app:getMeta", openDataDir: "app:openDataDir" } as const;

export type LedgerGroup = Exclude<keyof LedgerApi, keyof BootstrapLedgerApi>;
const catalogMethods = ["list", "save", "remove", "restore"] as const;
export const ledgerMethods = {
  members: catalogMethods,
  categories: catalogMethods,
  subtags: catalogMethods,
  transactions: ["list", "save", "saveWithInventory", "remove", "exportCsv"],
  mortgage: ["listFundAccounts", "getFundCredit", "saveFundAccount", "removeFundAccount", "recordMonthlyContribution",
    "quickRecordAllForMonth", "listFundRecords", "listPlans", "savePlan", "activatePlan", "removePlan",
    "getPlanOverview", "simulatePlanPrepayment", "previewPayment", "recordPayment", "recordPrepayment", "getPressureContext", "generateAiAdvice"],
  inventory: ["listZones", "saveZone", "removeZone", "restoreZone", "listFoodCategories", "saveFoodCategory",
    "removeFoodCategory", "restoreFoodCategory", "listBatches", "inbound", "updateBatch", "consume", "discard",
    "transfer", "removeBatch", "listMovements", "summary", "generateAiAdvice"],
  recurring: ["list", "save", "setActive", "remove", "record"],
  commute: ["listRules", "saveRule", "setRuleActive", "removeRule", "listOverrides", "saveOverride",
    "removeOverride", "listDay", "getOccurrence", "adjustOccurrence", "skipOccurrence", "restoreOccurrence"],
  budgets: ["list", "save", "remove", "progress"],
  analytics: ["summary", "breakdown"],
  ai: ["listProfiles", "saveProfile", "removeProfile", "setActiveProfile", "testConnection", "getHousehold",
    "saveHousehold", "generateReport", "listReports", "getReport", "removeReport", "followUp"],
  backup: ["export", "restore"],
} as const satisfies { [G in LedgerGroup]: readonly (keyof LedgerApi[G])[] };

export type DesktopLedgerApi = BootstrapLedgerApi & {
  [G in LedgerGroup]: Pick<LedgerApi[G], (typeof ledgerMethods)[G][number] & keyof LedgerApi[G]>;
};
