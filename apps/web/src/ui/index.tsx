/**
 * 全站共用的基礎元件：按鈕、面板、輸入框、對話框、toast。
 * 對話框與 toast 是命令式的（confirmDialog()、toast()），第一次呼叫時自己掛到 body，
 * 不需要在 App 裡放 Provider。
 */
import {
  forwardRef,
  useEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
} from 'react';
import { createRoot } from 'react-dom/client';
import './ui.css';

const cx = (...names: (string | false | null | undefined)[]) => names.filter(Boolean).join(' ');

// ───────────────────────── Button ─────────────────────────

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'default' | 'primary' | 'danger' | 'ghost';
  size?: 'md' | 'sm';
  /** 只有圖示的方形按鈕；記得給 aria-label */
  icon?: boolean;
  /** 危險按鈕的實心版本 */
  solid?: boolean;
  busy?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'default', size = 'md', icon, solid, busy, className, children, disabled, type = 'button', ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      className={cx(
        'ui-btn',
        variant !== 'default' && `ui-btn-${variant}`,
        size === 'sm' && 'ui-btn-sm',
        icon && 'ui-btn-icon',
        solid && 'ui-btn-solid',
        className,
      )}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      {...rest}
    >
      {busy ? <Spinner /> : null}
      {children}
    </button>
  );
});

export function Spinner({ label }: { label?: string }) {
  return <span className="ui-spinner" role={label ? 'status' : undefined} aria-label={label} />;
}

// ───────────────────────── Panel ─────────────────────────

export function Panel({
  title,
  actions,
  children,
  className,
}: {
  title?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cx('ui-panel', className)}>
      {title || actions ? (
        <header className="ui-panel-header">
          {title ? <h2 className="ui-panel-title">{title}</h2> : <span />}
          {actions}
        </header>
      ) : null}
      <div className="ui-panel-body">{children}</div>
    </section>
  );
}

// ───────────────────────── Inputs ─────────────────────────

export const TextInput = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function TextInput(
  { className, ...rest },
  ref,
) {
  return <input ref={ref} className={cx('ui-input', className)} {...rest} />;
});

export function Select({ className, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select className={cx('ui-select', className)} {...rest} />;
}

export function Field({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <label className="ui-field">
      <span>{label}</span>
      {children}
    </label>
  );
}

export function Notice({
  tone = 'info',
  title,
  children,
}: {
  tone?: 'info' | 'error';
  title?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className={cx('ui-notice', tone === 'error' && 'ui-notice-error')} role={tone === 'error' ? 'alert' : undefined}>
      {title ? <p className="ui-notice-title">{title}</p> : null}
      {children}
    </div>
  );
}

// ───────────────────────── 掛載工具 ─────────────────────────

function mountOnce(id: string, node: ReactNode) {
  if (typeof document === 'undefined' || document.getElementById(id)) return;
  const host = document.createElement('div');
  host.id = id;
  document.body.appendChild(host);
  createRoot(host).render(node);
}

// ───────────────────────── Toast ─────────────────────────

export type ToastKind = 'info' | 'ok' | 'error';
interface ToastItem {
  id: number;
  message: string;
  kind: ToastKind;
}

let toastSeq = 0;
let toastListener: ((items: ToastItem[]) => void) | null = null;
let toastItems: ToastItem[] = [];

function setToasts(next: ToastItem[]) {
  toastItems = next;
  toastListener?.(next);
}

/** 顯示一則短訊息；錯誤訊息停留較久 */
export function toast(message: string, kind: ToastKind = 'info', durationMs = kind === 'error' ? 7000 : 3500) {
  mountOnce('ui-toast-root', <ToastHost />);
  const id = ++toastSeq;
  setToasts([...toastItems.slice(-3), { id, message, kind }]);
  setTimeout(() => setToasts(toastItems.filter((t) => t.id !== id)), durationMs);
}

function ToastHost() {
  const [items, setItems] = useState(toastItems);
  useEffect(() => {
    toastListener = setItems;
    setItems(toastItems);
    return () => {
      toastListener = null;
    };
  }, []);
  return (
    <div className="ui-toasts" aria-live="polite">
      {items.map((t) => (
        <div key={t.id} className={cx('ui-toast', `ui-toast-${t.kind}`)} role={t.kind === 'error' ? 'alert' : 'status'}>
          <span>{t.message}</span>
          <button type="button" aria-label="關閉" onClick={() => setToasts(toastItems.filter((x) => x.id !== t.id))}>
            ✕
          </button>
        </div>
      ))}
    </div>
  );
}

// ───────────────────────── Dialog ─────────────────────────

interface DialogRequest {
  title: string;
  message?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  /** 有值就顯示輸入框（prompt） */
  input?: { label: string; value: string; placeholder?: string; maxLength?: number };
  resolve: (value: string | null) => void;
}

let dialogListener: ((req: DialogRequest | null) => void) | null = null;
const dialogQueue: DialogRequest[] = [];

function openDialog(req: Omit<DialogRequest, 'resolve'>): Promise<string | null> {
  mountOnce('ui-dialog-root', <DialogHost />);
  return new Promise((resolve) => {
    dialogQueue.push({ ...req, resolve });
    if (dialogQueue.length === 1) queueMicrotask(() => dialogListener?.(dialogQueue[0] ?? null));
  });
}

/** 確認對話框。按確認回 true，取消或 Esc 回 false */
export async function confirmDialog(opts: {
  title: string;
  message?: string;
  confirmLabel?: string;
  danger?: boolean;
}): Promise<boolean> {
  return (await openDialog(opts)) !== null;
}

/** 輸入對話框。取消回 null */
export function promptDialog(opts: {
  title: string;
  message?: string;
  label: string;
  value?: string;
  placeholder?: string;
  confirmLabel?: string;
  maxLength?: number;
}): Promise<string | null> {
  return openDialog({
    title: opts.title,
    message: opts.message,
    confirmLabel: opts.confirmLabel,
    input: { label: opts.label, value: opts.value ?? '', placeholder: opts.placeholder, maxLength: opts.maxLength },
  });
}

function DialogHost() {
  const [req, setReq] = useState<DialogRequest | null>(null);
  const [value, setValue] = useState('');
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    dialogListener = (next) => {
      setReq(next);
      setValue(next?.input?.value ?? '');
    };
    dialogListener(dialogQueue[0] ?? null);
    return () => {
      dialogListener = null;
    };
  }, []);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (req && !el.open) el.showModal();
    if (!req && el.open) el.close();
  }, [req]);

  const finish = (result: string | null) => {
    const current = dialogQueue.shift();
    current?.resolve(result);
    const next = dialogQueue[0] ?? null;
    setReq(next);
    setValue(next?.input?.value ?? '');
  };

  return (
    <dialog
      ref={ref}
      className="ui-dialog"
      onCancel={(e) => {
        e.preventDefault();
        finish(null);
      }}
    >
      {req ? (
        <form
          method="dialog"
          onSubmit={(e) => {
            e.preventDefault();
            if (req.input && !value.trim()) return;
            finish(req.input ? value.trim() : '');
          }}
        >
          <h2>{req.title}</h2>
          {req.message ? <p>{req.message}</p> : null}
          {req.input ? (
            <Field label={req.input.label}>
              <TextInput
                autoFocus
                value={value}
                placeholder={req.input.placeholder}
                maxLength={req.input.maxLength}
                onChange={(e) => setValue(e.target.value)}
              />
            </Field>
          ) : null}
          <div className="ui-dialog-actions">
            <Button variant="ghost" onClick={() => finish(null)}>
              {req.cancelLabel ?? '取消'}
            </Button>
            <Button
              type="submit"
              variant={req.danger ? 'danger' : 'primary'}
              solid={req.danger}
              autoFocus={!req.input}
              disabled={Boolean(req.input && !value.trim())}
            >
              {req.confirmLabel ?? '確定'}
            </Button>
          </div>
        </form>
      ) : null}
    </dialog>
  );
}
