import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import clsx from 'clsx';
import {
  AlertTriangle,
  CheckCircle2,
  CircleHelp,
  Info,
  Loader2,
  X,
  XCircle,
  type LucideIcon,
} from 'lucide-react';

/* ---------------------------------------------------------------- status */

export type StatusTone = 'ok' | 'warn' | 'serious' | 'crit' | 'idle';

/**
 * Every status is icon + label + colour. Colour alone never carries the
 * meaning, which is what makes the reserved status palette safe to use at
 * sub-3:1 contrast on a light surface.
 */
const TONE: Record<StatusTone, { icon: LucideIcon; text: string; bg: string; ring: string; dot: string }> = {
  ok: {
    icon: CheckCircle2,
    text: 'text-[var(--color-ok)]',
    bg: 'bg-[color-mix(in_srgb,var(--color-ok)_14%,transparent)]',
    ring: 'ring-[color-mix(in_srgb,var(--color-ok)_35%,transparent)]',
    dot: 'bg-[var(--color-ok)]',
  },
  warn: {
    icon: AlertTriangle,
    text: 'text-[var(--color-warn)]',
    bg: 'bg-[color-mix(in_srgb,var(--color-warn)_16%,transparent)]',
    ring: 'ring-[color-mix(in_srgb,var(--color-warn)_40%,transparent)]',
    dot: 'bg-[var(--color-warn)]',
  },
  serious: {
    icon: AlertTriangle,
    text: 'text-[var(--color-serious)]',
    bg: 'bg-[color-mix(in_srgb,var(--color-serious)_16%,transparent)]',
    ring: 'ring-[color-mix(in_srgb,var(--color-serious)_40%,transparent)]',
    dot: 'bg-[var(--color-serious)]',
  },
  crit: {
    icon: XCircle,
    text: 'text-[var(--color-crit)]',
    bg: 'bg-[color-mix(in_srgb,var(--color-crit)_15%,transparent)]',
    ring: 'ring-[color-mix(in_srgb,var(--color-crit)_40%,transparent)]',
    dot: 'bg-[var(--color-crit)]',
  },
  idle: {
    icon: CircleHelp,
    text: 'text-[var(--color-idle)]',
    bg: 'bg-[color-mix(in_srgb,var(--color-idle)_14%,transparent)]',
    ring: 'ring-[color-mix(in_srgb,var(--color-idle)_30%,transparent)]',
    dot: 'bg-[var(--color-idle)]',
  },
};

export function StatusBadge({
  tone,
  label,
  className,
  pulse = false,
}: {
  tone: StatusTone;
  label: string;
  className?: string;
  pulse?: boolean;
}): ReactNode {
  const t = TONE[tone];
  const Icon = t.icon;
  return (
    <span
      className={clsx(
        'inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium ring-1',
        t.bg,
        t.text,
        t.ring,
        className,
      )}
    >
      <Icon size={12} strokeWidth={2.5} className={clsx('shrink-0', pulse && 'pulse-dot')} aria-hidden />
      {label}
    </span>
  );
}

export function StatusDot({ tone, pulse = false, title }: { tone: StatusTone; pulse?: boolean; title?: string }): ReactNode {
  return (
    <span
      className={clsx('inline-block size-2 shrink-0 rounded-full', TONE[tone].dot, pulse && 'pulse-dot')}
      title={title}
      role={title ? 'img' : undefined}
      aria-label={title}
    />
  );
}

/* ------------------------------------------------------------------ card */

export function Card({
  children,
  className,
  padded = true,
}: {
  children: ReactNode;
  className?: string;
  padded?: boolean;
}): ReactNode {
  return <div className={clsx('card', padded && 'p-4', className)}>{children}</div>;
}

export function CardHeader({
  title,
  subtitle,
  action,
  icon: Icon,
}: {
  title: string;
  subtitle?: ReactNode;
  action?: ReactNode;
  icon?: LucideIcon;
}): ReactNode {
  return (
    <div className="mb-3 flex items-start justify-between gap-3">
      <div className="min-w-0">
        <h2 className="flex items-center gap-2 text-sm font-semibold tracking-tight">
          {Icon && <Icon size={15} className="subtle shrink-0" aria-hidden />}
          <span className="truncate">{title}</span>
        </h2>
        {subtitle && <p className="muted mt-0.5 text-xs">{subtitle}</p>}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

/* ---------------------------------------------------------------- button */

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';

const BUTTON_VARIANT: Record<ButtonVariant, string> = {
  primary: 'bg-[var(--color-accent)] text-white hover:brightness-110 border-transparent',
  secondary: 'bg-[var(--card)] hover:bg-[var(--card-hover)] border-[var(--border-strong)]',
  ghost: 'bg-transparent hover:bg-[var(--card-hover)] border-transparent',
  danger:
    'bg-[color-mix(in_srgb,var(--color-crit)_12%,transparent)] text-[var(--color-crit)] border-[color-mix(in_srgb,var(--color-crit)_35%,transparent)] hover:bg-[color-mix(in_srgb,var(--color-crit)_20%,transparent)]',
};

export function Button({
  children,
  variant = 'secondary',
  size = 'md',
  loading = false,
  icon: Icon,
  className,
  disabled,
  ...rest
}: {
  children?: ReactNode;
  variant?: ButtonVariant;
  size?: 'sm' | 'md';
  loading?: boolean;
  icon?: LucideIcon;
} & React.ButtonHTMLAttributes<HTMLButtonElement>): ReactNode {
  return (
    <button
      className={clsx(
        'inline-flex items-center justify-center gap-1.5 rounded-lg border font-medium transition',
        'disabled:cursor-not-allowed disabled:opacity-50',
        size === 'sm' ? 'px-2.5 py-1 text-xs' : 'px-3 py-1.5 text-sm',
        BUTTON_VARIANT[variant],
        className,
      )}
      disabled={disabled || loading}
      {...rest}
    >
      {loading ? (
        <Loader2 size={size === 'sm' ? 12 : 14} className="animate-spin" aria-hidden />
      ) : (
        Icon && <Icon size={size === 'sm' ? 12 : 14} aria-hidden />
      )}
      {children}
    </button>
  );
}

/* ------------------------------------------------------------------ misc */

export function Input({
  className,
  ...rest
}: React.InputHTMLAttributes<HTMLInputElement>): ReactNode {
  return (
    <input
      className={clsx(
        'w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg)] px-3 py-1.5 text-sm',
        'placeholder:text-[var(--fg-subtle)] transition focus:border-[var(--color-accent)]',
        className,
      )}
      {...rest}
    />
  );
}

export function Select({
  className,
  children,
  ...rest
}: React.SelectHTMLAttributes<HTMLSelectElement>): ReactNode {
  return (
    <select
      className={clsx(
        'rounded-lg border border-[var(--border-strong)] bg-[var(--bg)] px-2.5 py-1.5 text-sm',
        className,
      )}
      {...rest}
    >
      {children}
    </select>
  );
}

export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
}: {
  icon: LucideIcon;
  title: string;
  description?: string;
  action?: ReactNode;
}): ReactNode {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
      <Icon size={30} className="subtle mb-3" aria-hidden />
      <p className="text-sm font-medium">{title}</p>
      {description && <p className="muted mt-1 max-w-sm text-xs leading-relaxed">{description}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function Skeleton({ className }: { className?: string }): ReactNode {
  return <div className={clsx('skeleton rounded', className)} />;
}

/** Horizontal usage meter. Threshold colours match the status palette. */
export function Meter({
  value,
  warnAt = 75,
  critAt = 90,
  className,
  label,
}: {
  value: number;
  warnAt?: number;
  critAt?: number;
  className?: string;
  label?: string;
}): ReactNode {
  const pct = Math.min(100, Math.max(0, value));
  const color = pct >= critAt ? 'var(--color-crit)' : pct >= warnAt ? 'var(--color-warn)' : 'var(--color-ok)';
  return (
    <div
      className={clsx('h-1.5 w-full overflow-hidden rounded-full bg-[var(--border)]', className)}
      role="meter"
      aria-valuenow={Math.round(pct)}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-label={label}
    >
      <div
        className="h-full rounded-full transition-[width] duration-500"
        style={{ width: `${pct}%`, background: color }}
      />
    </div>
  );
}

/* ----------------------------------------------------------------- modal */

export function Modal({
  open,
  onClose,
  title,
  children,
  width = 'max-w-lg',
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  width?: string;
}): ReactNode {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    // Move focus into the dialog so keyboard users aren't left behind it.
    ref.current?.focus();
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = '';
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 backdrop-blur-sm sm:items-center sm:p-4"
      onClick={onClose}
    >
      <div
        ref={ref}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={clsx(
          'card max-h-[90vh] w-full overflow-y-auto rounded-b-none sm:rounded-b-xl',
          width,
        )}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sticky top-0 flex items-center justify-between gap-3 border-b bg-[var(--card)] px-4 py-3">
          <h2 className="text-sm font-semibold">{title}</h2>
          <Button variant="ghost" size="sm" onClick={onClose} aria-label="Close dialog">
            <X size={15} aria-hidden />
          </Button>
        </div>
        <div className="p-4">{children}</div>
      </div>
    </div>
  );
}

/* ----------------------------------------------------------------- toast */

interface Toast {
  id: number;
  tone: StatusTone;
  message: string;
}

const ToastContext = createContext<(message: string, tone?: StatusTone) => void>(() => {});

export function useToast(): (message: string, tone?: StatusTone) => void {
  return useContext(ToastContext);
}

export function ToastProvider({ children }: { children: ReactNode }): ReactNode {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const nextId = useRef(1);

  const push = useCallback((message: string, tone: StatusTone = 'ok') => {
    const id = nextId.current++;
    setToasts((prev) => [...prev, { id, tone, message }]);
    window.setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 5000);
  }, []);

  const value = useMemo(() => push, [push]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="pointer-events-none fixed inset-x-0 bottom-4 z-[60] flex flex-col items-center gap-2 px-4">
        {toasts.map((t) => {
          const Icon = t.tone === 'ok' ? CheckCircle2 : t.tone === 'crit' ? XCircle : Info;
          return (
            <div
              key={t.id}
              role="status"
              className={clsx(
                'card pointer-events-auto flex max-w-md items-center gap-2 px-3 py-2 text-sm shadow-lg ring-1',
                TONE[t.tone].ring,
              )}
            >
              <Icon size={15} className={clsx('shrink-0', TONE[t.tone].text)} aria-hidden />
              <span>{t.message}</span>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
}
