import type { DesktopLedgerApi } from "../shared/types";

declare global {
  interface Window {
    readonly ledgerApi: DesktopLedgerApi;
  }
}
