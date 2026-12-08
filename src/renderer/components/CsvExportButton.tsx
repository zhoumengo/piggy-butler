import { Download } from "lucide-react";
import type { TransactionFilter } from "../../shared/types";
import { useLedgerAction } from "../ledgerUi";

export function CsvExportButton({ filter, onNotice }: { filter: TransactionFilter; onNotice(message: string): void }) {
  const action = useLedgerAction();
  return <div>
    <button className="quiet-button" type="button" disabled={action.busy} onClick={() => void action.run(async () => {
      if (filter.startDate && filter.endDate && filter.startDate > filter.endDate) throw new Error("开始日期不能晚于结束日期");
      const path = await window.ledgerApi.transactions.exportCsv(filter);
      if (path) onNotice("CSV 账单已保存至 " + path);
    })}><Download size={15} />导出 CSV</button>
    {action.error && <p className="error-text" role="alert">{action.error}</p>}
  </div>;
}
