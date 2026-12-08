import path from "node:path";
import { pathToFileURL } from "node:url";
import { app, BrowserWindow, dialog } from "electron";
import { LedgerDatabase } from "./db/database";
import { registerLedgerIpc } from "./ipc/ledgerIpc";
import { createAiService } from "./services/aiService";
import { createCommuteService } from "./services/commuteService";
import { createRecurringService } from "./services/recurringService";

const rendererFile = path.join(__dirname, "..", "renderer", "index.html");
const rendererUrl = pathToFileURL(rendererFile).href;
let mainWindow: BrowserWindow | null = null;
let database: LedgerDatabase | undefined;

async function openWindow(): Promise<void> {
  const window = new BrowserWindow({
    title: "猪猪管家",
    icon: path.join(__dirname, "icon.png"),
    width: 1240,
    height: 820,
    minWidth: 900,
    minHeight: 620,
    backgroundColor: "#FFFBF7",
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "..", "preload", "index.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  mainWindow = window;
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  window.once("ready-to-show", () => window.show());
  window.on("closed", () => { mainWindow = null; });
  await window.loadFile(rendererFile);
}

function startupFailed(error: unknown): void {
  dialog.showErrorBox("无法打开猪猪管家", error instanceof Error ? error.message : String(error));
  app.exit(1);
}

// sql.js keeps a working copy in memory. Only one desktop process may own the ledger.
if (app.requestSingleInstanceLock()) {
  app.on("second-instance", () => {
    if (mainWindow?.isMinimized()) mainWindow.restore();
    mainWindow?.focus();
  });
  app.whenReady().then(async () => {
    database = new LedgerDatabase();
    await database.init(app.isPackaged ? path.join(process.resourcesPath, "app.asar.unpacked", "dist", "main", "sql-wasm.wasm") : undefined);
    const recurring = createRecurringService(database);
    const commute = createCommuteService(database);
    recurring.runAutoGeneration();
    commute.runAutoGeneration();
    registerLedgerIpc(database, recurring, createAiService(database), (event) => event.sender === mainWindow?.webContents &&
      event.senderFrame === event.sender.mainFrame && event.senderFrame.url === rendererUrl, commute);
    await openWindow();
    app.on("activate", () => {
      if (!mainWindow) void openWindow().catch(startupFailed);
    });
  }).catch(startupFailed);
  app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
  app.on("will-quit", () => database?.close());
} else {
  app.quit();
}
