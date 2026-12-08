import { readFileSync } from "node:fs";
import path from "node:path";
import { BrowserWindow, dialog, type OpenDialogOptions, type SaveDialogOptions } from "electron";
import { localDate } from "../../shared/date";
import type { TransactionFilter } from "../../shared/types";
import { writeFileAtomically } from "../atomicFile";
import type { createBackupService } from "../services/backupService";

async function saveFile(title: string, name: string, extension: "csv" | "json", content: () => string): Promise<string | null> {
  const options: SaveDialogOptions = {
    title, defaultPath: name + "-" + localDate().replaceAll("-", "") + "." + extension,
    filters: [{ name: extension.toUpperCase(), extensions: [extension] }],
  };
  const parent = BrowserWindow.getFocusedWindow();
  const { canceled, filePath } = parent ? await dialog.showSaveDialog(parent, options) : await dialog.showSaveDialog(options);
  if (canceled || !filePath) return null;
  if (path.extname(filePath).toLowerCase() !== "." + extension) throw new Error("请选择以 ." + extension + " 结尾的文件名");
  writeFileAtomically(filePath, content());
  return filePath;
}

export function createFileDialogs(service: ReturnType<typeof createBackupService>) {
  return {
    exportCsv: (filter: TransactionFilter) =>
      saveFile("导出 CSV 账单", "猪猪管家账单", "csv", () => service.buildTransactionsCsv(filter)),
    export: () => saveFile("导出全量备份", "猪猪管家备份", "json", () => JSON.stringify(service.createBackupSnapshot(), null, 2)),
    async restore() {
      const options: OpenDialogOptions = {
        title: "选择猪猪管家备份", filters: [{ name: "JSON", extensions: ["json"] }], properties: ["openFile"],
      };
      const parent = BrowserWindow.getFocusedWindow();
      const { canceled, filePaths } = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
      if (canceled || !filePaths[0]) return null;
      const content = readFileSync(filePaths[0]);
      let raw: unknown;
      try { raw = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(content)); }
      catch { throw new Error("备份文件不是有效的 UTF-8 JSON，请检查文件是否完整"); }
      return service.restoreBackupSnapshot(raw);
    },
  };
}
