import { contextBridge, ipcRenderer } from "electron";
import { appChannels, ledgerMethods, type DesktopLedgerApi, type LedgerApi, type LedgerGroup } from "../shared/types";

function bindGroup<G extends LedgerGroup>(group: G): DesktopLedgerApi[G] {
  return Object.fromEntries(ledgerMethods[group].map((method) =>
    [method, (...args: unknown[]) => ipcRenderer.invoke(group + ":" + method, ...args)])) as DesktopLedgerApi[G];
}

const ledgerApi: LedgerApi = {
  getMeta: () => ipcRenderer.invoke(appChannels.getMeta),
  openDataDir: () => ipcRenderer.invoke(appChannels.openDataDir),
  members: bindGroup("members"),
  categories: bindGroup("categories"),
  subtags: bindGroup("subtags"),
  transactions: bindGroup("transactions"),
  inventory: bindGroup("inventory"),
  mortgage: bindGroup("mortgage"),
  recurring: bindGroup("recurring"),
  commute: bindGroup("commute"),
  budgets: bindGroup("budgets"),
  analytics: bindGroup("analytics"),
  ai: bindGroup("ai"),
  backup: bindGroup("backup"),
};

contextBridge.exposeInMainWorld("ledgerApi", ledgerApi);
