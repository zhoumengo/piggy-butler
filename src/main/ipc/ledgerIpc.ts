import { app, ipcMain, shell, type IpcMainInvokeEvent } from "electron";
import { appChannels, ledgerMethods, type LedgerApi, type LedgerGroup } from "../../shared/types";
import type { LedgerDatabase } from "../db/database";
import type { createAiService } from "../services/aiService";
import { createAnalyticsService } from "../services/analyticsService";
import { createBackupService } from "../services/backupService";
import { createBudgetService } from "../services/budgetService";
import { createCatalogService } from "../services/catalogService";
import { createCommuteService } from "../services/commuteService";
import { createInventoryService } from "../services/inventoryService";
import { createMortgageService } from "../services/mortgageService";
import type { createRecurringService } from "../services/recurringService";
import { createTransactionService } from "../services/transactionService";
import { createFileDialogs } from "./fileDialogs";

type ServiceGroups = { [G in LedgerGroup]: {
  [M in keyof LedgerApi[G]]: LedgerApi[G][M] extends (...args: infer Args) => Promise<infer Result>
    ? (...args: Args) => Result | Promise<Result> : never;
} };

export function registerLedgerIpc(db: LedgerDatabase, recurring: ReturnType<typeof createRecurringService>,
  ai: ReturnType<typeof createAiService>, isAppFrame: (event: IpcMainInvokeEvent) => boolean, commute = createCommuteService(db)): void {
  function handle<Args extends unknown[]>(channel: string, method: (...args: Args) => unknown) {
    ipcMain.handle(channel, (event, ...args) => {
      if (!isAppFrame(event)) throw new Error("账本只接受本地应用窗口的请求");
      return method(...args as Args);
    });
  }

  handle(appChannels.getMeta, (): Awaited<ReturnType<LedgerApi["getMeta"]>> => ({
    version: app.getVersion(), dbPath: db.dbPath, dataDir: db.dataDir, ready: db.ready, counts: db.getCounts(),
  }));
  handle(appChannels.openDataDir, async () => {
    const error = await shell.openPath(db.dataDir);
    if (error) throw new Error("无法打开数据目录：" + error);
  });
  const budgets = createBudgetService(db);
  const files = createFileDialogs(createBackupService(db));
  const services: ServiceGroups = {
    ...createCatalogService(db), transactions: { ...createTransactionService(db), exportCsv: files.exportCsv },
    inventory: createInventoryService(db, ai), mortgage: createMortgageService(db, ai), recurring, commute, budgets,
    analytics: createAnalyticsService(db, budgets), ai, backup: { export: files.export, restore: files.restore },
  };
  for (const group of Object.keys(ledgerMethods) as LedgerGroup[]) {
    const handlers: Record<string, (...args: never[]) => unknown> = services[group];
    for (const method of ledgerMethods[group]) handle(group + ":" + method, handlers[method]!);
  }
}
