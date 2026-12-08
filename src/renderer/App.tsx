import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import {
  CalendarDays, ChartNoAxesColumnIncreasing, Check, ChevronRight, Database,
  House, Landmark, Plus, ReceiptText, Refrigerator, Repeat2, Settings2, Sparkles,
} from "lucide-react";
import { localDate } from "../shared/date";
import type { TransactionDetail } from "../shared/types";
import { LedgerPage } from "./LedgerPage";
import { RecurringBudgetsPage } from "./RecurringBudgetsPage";
import { SettingsPage } from "./SettingsPage";
import { TransactionModal } from "./TransactionModal";
import { PiggyMascot } from "./components/PiggyMascot";
import { useLedgerData } from "./ledgerUi";
import { DashboardPage } from "./pages/DashboardPage";
import { InventoryPage } from "./pages/InventoryPage";

const AiAdvisorPage = lazy(() => import("./pages/AiAdvisorPage"));
const MortgagePage = lazy(() => import("./pages/MortgagePage"));
const stockBadgeSeenKey = "piggy-butler:inventory-badge-seen";

interface StockBadgeSeen {
  date: string;
  expired: number;
  expiring: number;
}

function readStockBadgeSeen(): StockBadgeSeen | null {
  try {
    const raw = window.localStorage.getItem(stockBadgeSeenKey);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const { date, expired, expiring } = parsed as Record<string, unknown>;
    if (typeof date !== "string" || typeof expired !== "number" || typeof expiring !== "number") return null;
    if (!Number.isSafeInteger(expired) || expired < 0 || !Number.isSafeInteger(expiring) || expiring < 0) return null;
    return { date, expired, expiring };
  } catch {
    return null;
  }
}

function writeStockBadgeSeen(seen: StockBadgeSeen | null): void {
  try {
    if (seen) window.localStorage.setItem(stockBadgeSeenKey, JSON.stringify(seen));
    else window.localStorage.removeItem(stockBadgeSeenKey);
  } catch {}
}

export function clearStockBadgeSeen(): void {
  writeStockBadgeSeen(null);
}
const navigation = [
  { label: "统计看板", icon: ChartNoAxesColumnIncreasing },
  { label: "账单明细", icon: ReceiptText },
  { label: "周期与预算", icon: Repeat2 },
  { label: "食材库存", icon: Refrigerator },
  { label: "房贷与公积金", icon: Landmark },
  { label: "AI 财务顾问", icon: Sparkles },
  { label: "设置与数据", icon: Settings2 },
] as const;
type Tab = (typeof navigation)[number]["label"];

export function App() {
  const [tab, setTab] = useState<Tab>("统计看板");
  const [revision, setRevision] = useState(0);
  const [editing, setEditing] = useState<TransactionDetail | "new">();
  const [notice, setNotice] = useState<{ message: string }>();
  const { data, error, loading } = useLedgerData(useCallback(async () => {
    const api = window.ledgerApi;
    if (!api) throw new Error("请在猪猪管家桌面应用中打开本地账本。");
    const [meta, members, categories, subtags] = await Promise.all([
      api.getMeta(), api.members.list(), api.categories.list(), api.subtags.list(),
    ]);
    if (!meta.ready) throw new Error("本地数据库尚未就绪。");
    return { meta, catalog: { members, categories, subtags } };
  }, [revision]));
  const inventory = useLedgerData(useCallback(async () => {
    const api = window.ledgerApi.inventory;
    const [zones, foodCategories] = await Promise.all([api.listZones(), api.listFoodCategories()]);
    return { zones, foodCategories };
  }, [revision]));
  const inventorySummary = useLedgerData(useCallback(() => window.ledgerApi.inventory.summary(), [revision]));
  const badge = inventorySummary.error ? undefined : inventorySummary.data;
  const [badgeSeen, setBadgeSeen] = useState<StockBadgeSeen | null>(() => readStockBadgeSeen());
  const today = localDate();

  useEffect(() => {
    if (!badge) return;
    if (badge.urgentCount === 0) {
      if (badgeSeen) {
        writeStockBadgeSeen(null);
        setBadgeSeen(null);
      }
      return;
    }
    if (tab === "食材库存") {
      const next: StockBadgeSeen = { date: today, expired: badge.alertCounts.expired, expiring: badge.alertCounts.expiring };
      if (!badgeSeen || badgeSeen.date !== next.date || badgeSeen.expired !== next.expired || badgeSeen.expiring !== next.expiring) {
        writeStockBadgeSeen(next);
        setBadgeSeen(next);
      }
    }
  }, [tab, today, badge, badgeSeen]);

  const badgeDismissed = Boolean(
    badge && badgeSeen && badgeSeen.date === today
      && badge.alertCounts.expired <= badgeSeen.expired
      && badge.urgentCount <= badgeSeen.expired + badgeSeen.expiring,
  );
  const showStockBadge = Boolean(badge && badge.urgentCount > 0 && tab !== "食材库存" && !badgeDismissed);

  useEffect(() => {
    let day = localDate();
    let timer: number;
    function refreshOnNewDay() {
      const now = new Date();
      const today = localDate(now);
      if (day !== today) { day = today; setRevision((value) => value + 1); }
      const midnight = new Date(now);
      midnight.setHours(24, 0, 0, 0);
      window.clearTimeout(timer);
      timer = window.setTimeout(refreshOnNewDay, midnight.getTime() - now.getTime());
    }
    refreshOnNewDay();
    window.addEventListener("focus", refreshOnNewDay);
    return () => { window.clearTimeout(timer); window.removeEventListener("focus", refreshOnNewDay); };
  }, []);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(undefined), 3200);
    return () => window.clearTimeout(timer);
  }, [notice]);

  function notify(message: string) {
    setNotice({ message });
  }
  function refresh(message?: string) {
    if (message) notify(message);
    setBadgeSeen(readStockBadgeSeen());
    setRevision((value) => value + 1);
  }
  const meta = data?.meta;
  let connectionStatus = "正在连接账本";
  if (meta?.ready) connectionStatus = "猪猪管家已就位";
  if (error) connectionStatus = "账本未连接";
  const openEntry = () => setEditing("new");
  const dateLabel = new Intl.DateTimeFormat("zh-CN", { dateStyle: "full" }).format(new Date());

  return (
    <div className="min-h-screen bg-canvas text-ink">
      <aside className="sidebar">
        <div className="brand" title="家庭财务与生活小管家"><PiggyMascot variant="icon" />
          <div><strong>猪猪管家</strong><span>家庭生活小管家</span></div>
        </div>
        <button className="primary-button mx-5 my-6" aria-label="+ 记一笔" disabled={!data || loading || Boolean(error)} onClick={openEntry}>
          <Plus size={19} strokeWidth={2.3} />记一笔
        </button>
        <nav aria-label="主导航" className="space-y-1 px-3">
          {navigation.map(({ label, icon: Icon }) => (
            <button key={label} aria-current={tab === label ? "page" : undefined} className="nav-item" onClick={() => setTab(label)}>
              <Icon size={19} strokeWidth={1.7} />{label}
              {label === "食材库存" && showStockBadge && badge && <span className="stock-nav-badge"
                data-alert={badge.alertCounts.expired > 0 ? "expired" : "expiring"}
                aria-label={badge.urgentCount + " 件过期或临期食材"}>{badge.urgentCount}</span>}
            </button>
          ))}
        </nav>
        <div className="sidebar-foot" role="status">
          <div className="foot-icon">{meta?.ready ? <Check size={17} /> : <Database size={16} />}</div>
          <div><strong>{connectionStatus}</strong>
            {meta && <span>版本 {meta.version}</span>}
          </div>
        </div>
      </aside>
      <main className="ml-[220px] min-h-screen">
        <header className="topbar">
          <div className="breadcrumb"><House size={15} /><span>猪猪管家</span><ChevronRight size={13} /><span className="text-ink">{tab}</span></div>
          <span className="flex items-center gap-2"><CalendarDays size={15} />{dateLabel}</span>
        </header>
        <div className="content">
          <h1>{tab}</h1>
          {error && <div className="connection-error" role="alert">{error}
            <button className="text-button" onClick={() => refresh()}>重新连接</button>
          </div>}
          {!data && !error && <p role="status" className="empty-line">正在读取账本…</p>}
          {data && tab === "统计看板" && <DashboardPage catalog={data.catalog} revision={revision} onChange={refresh} onEdit={setEditing} />}
          {data && tab === "账单明细" && <LedgerPage catalog={data.catalog} revision={revision} onChange={refresh} onEdit={setEditing} onCreate={openEntry} onNotice={notify} />}
          {data && tab === "周期与预算" && <RecurringBudgetsPage catalog={data.catalog} revision={revision} onChange={refresh} />}
          {data && tab === "食材库存" && <InventoryPage catalog={data.catalog} inventory={inventory} summary={inventorySummary}
            revision={revision} onChange={refresh} openSettings={() => setTab("设置与数据")} />}
          {data && tab === "房贷与公积金" && <Suspense fallback={<p role="status" className="empty-line">正在打开房贷与公积金…</p>}>
            <MortgagePage catalog={data.catalog} revision={revision} onChange={refresh} openSettings={() => setTab("设置与数据")} />
          </Suspense>}
          {data && tab === "AI 财务顾问" && <Suspense fallback={<p role="status" className="empty-line">正在打开财务顾问…</p>}>
            <AiAdvisorPage members={data.catalog.members} revision={revision} onChange={refresh} openSettings={() => setTab("设置与数据")} />
          </Suspense>}
          {data && tab === "设置与数据" && <SettingsPage catalog={data.catalog} meta={data.meta} revision={revision} onChange={refresh} onNotice={notify} />}
        </div>
      </main>
      {notice && <div className="toast" role="status"><Check size={16} className="shrink-0" /><span className="break-all">{notice.message}</span></div>}
      {editing && data && <TransactionModal catalog={data.catalog} inventory={inventory} transaction={editing === "new" ? undefined : editing}
        onClose={() => setEditing(undefined)} onSave={refresh} onRetry={() => refresh()} />}
    </div>
  );
}
