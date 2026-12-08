import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { X } from "lucide-react";
import { formatCents } from "../shared/money";
import type { Category, EntryType, Member, Subtag } from "../shared/types";

export interface Catalog {
  members: Member[];
  categories: Category[];
  subtags: Subtag[];
}

export interface PageProps {
  catalog: Catalog;
  revision: number;
  onChange(message?: string): void;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "") : "操作失败，请重试";
}

export interface LedgerLoad<T> { data?: T; loading: boolean; error?: string }

/** Keep the last snapshot while refreshing; ignore late replies for an older filter or an unmounted page. */
export function useLedgerData<T>(load: () => Promise<T>): LedgerLoad<T> {
  const [state, setState] = useState<{ request?: typeof load; data?: T; error?: string }>({});
  useEffect(() => {
    let current = true;
    async function read() {
      try {
        const data = await load();
        if (current) setState({ request: load, data });
      } catch (error) {
        if (current) setState((previous) => ({ ...previous, request: load, error: errorMessage(error) }));
      }
    }
    void read();
    return () => { current = false; };
  }, [load]);
  return { data: state.data, loading: state.request !== load, error: state.request === load ? state.error : undefined };
}

export function useLedgerAction() {
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function run(action: () => Promise<void>) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError("");
    try { await action(); }
    catch (error) { setError(errorMessage(error)); }
    finally { running.current = false; setBusy(false); }
  }
  return { run, busy, error };
}

export function LedgerDialog({ title, headerBadge, children, onClose, wide, busy }: {
  title: string; headerBadge?: ReactNode; children: ReactNode; onClose(): void; wide?: boolean; busy?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const element = dialog.current!;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    element.showModal();
    return () => {
      element.close();
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);
  return <dialog ref={dialog} aria-labelledby={titleId} className={wide ? "ledger-dialog wide" : "ledger-dialog"}
    onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}>
    <header className="dialog-head"><h2 id={titleId}>{title}</h2>{headerBadge}
      <button type="button" className="icon-button" aria-label="关闭" onClick={onClose} disabled={busy}><X size={18} /></button>
    </header>
    {children}
  </dialog>;
}

export function FormDialog({ title, children, submitLabel = "保存", submitDisabled, danger = false, keepOpen = false, wide, onSubmit, onClose, otherActions }: {
  title: string; children: ReactNode; submitLabel?: string; danger?: boolean; keepOpen?: boolean; wide?: boolean;
  submitDisabled?: boolean; otherActions?: { label: string; run(): Promise<void> }[];
  onSubmit(): Promise<void>; onClose(): void;
}) {
  const action = useLedgerAction();
  return <LedgerDialog title={title} wide={wide} busy={action.busy} onClose={onClose}>
    <form noValidate onSubmit={(event) => {
      event.preventDefault();
      if (submitDisabled) return;
      void action.run(async () => { await onSubmit(); if (!keepOpen) onClose(); });
    }}>
      <fieldset className="dialog-body" disabled={action.busy}>{children}</fieldset>
      {otherActions?.length && <div className="row-actions px-6 pb-4">{otherActions.map((item) =>
        <button type="button" className="text-button" key={item.label} disabled={action.busy}
          onClick={() => void action.run(async () => { await item.run(); onClose(); })}>{item.label}</button>)}</div>}
      {action.error && <p role="alert" className="error-text mx-6">{action.error}</p>}
      <footer className="dialog-foot">
        <button type="button" className="quiet-button" disabled={action.busy} onClick={onClose}>取消</button>
        <button type="submit" className={danger ? "danger-button" : "primary-button"} disabled={action.busy || submitDisabled}>
          {action.busy ? "处理中…" : submitLabel}
        </button>
      </footer>
    </form>
  </LedgerDialog>;
}

export function LoadState({ data, error, loading, onRetry }: LedgerLoad<unknown> & { onRetry(): void }) {
  if (error) return <div className="connection-error" role="alert">{error}
    <button type="button" className="text-button" onClick={() => onRetry()}>重试</button></div>;
  if (loading && data === undefined) return <p role="status" className="empty-line">正在读取账本…</p>;
  return null;
}

export function ColorDot({ color }: { color: string }) {
  return <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" className="shrink-0">
    <circle cx="5" cy="5" r="4.5" fill={color} />
  </svg>;
}

export function MemberBadge({ name, color }: { name: string; color: string }) {
  return <span className="member-badge"><ColorDot color={color} />{name}</span>;
}

export function TypeSwitch({ value, onChange }: { value: EntryType; onChange(value: EntryType): void }) {
  return <div className="segmented" role="group" aria-label="收支类型">
    {(["expense", "income"] as const).map((type) => <button type="button" key={type} aria-pressed={value === type}
      onClick={() => onChange(type)}>{type === "expense" ? "支出" : "收入"}</button>)}
  </div>;
}

export function SignedAmount({ type, cents }: { type: EntryType; cents: number }) {
  return <span className={type === "expense" ? "money expense" : "money income"}>
    {type === "expense" ? "-¥" : "+¥"}{formatCents(cents)}
  </span>;
}
