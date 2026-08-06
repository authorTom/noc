import { useId, useState, type ReactNode } from 'react';
import clsx from 'clsx';
import { Eye, Lock, Plus, X } from 'lucide-react';
import { Input, Select } from './ui';
import { SECRET_MASK } from '../api/types';

/** Label + control + hint, so every form field is laid out the same way. */
export function Field({
  label,
  hint,
  children,
  required = false,
  className,
}: {
  label: string;
  hint?: ReactNode;
  children: ReactNode;
  required?: boolean;
  className?: string;
}): ReactNode {
  return (
    <label className={clsx('block', className)}>
      <span className="muted mb-1 block text-xs font-medium">
        {label}
        {required && <span className="ml-0.5 text-[var(--color-crit)]">*</span>}
      </span>
      {children}
      {hint && <span className="subtle mt-1 block text-[11px] leading-relaxed">{hint}</span>}
    </label>
  );
}

export function TextField({
  label,
  value,
  onChange,
  hint,
  placeholder,
  required,
  disabled,
  type = 'text',
  className,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  hint?: ReactNode;
  placeholder?: string;
  required?: boolean;
  disabled?: boolean;
  type?: string;
  className?: string;
}): ReactNode {
  return (
    <Field label={label} hint={hint} required={required} className={className}>
      <Input
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        disabled={disabled}
        spellCheck={false}
        autoCapitalize="off"
      />
    </Field>
  );
}

export function NumberField({
  label,
  value,
  onChange,
  hint,
  min,
  max,
  step,
  suffix,
  className,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  hint?: ReactNode;
  min?: number;
  max?: number;
  step?: number;
  suffix?: string;
  className?: string;
}): ReactNode {
  return (
    <Field label={label} hint={hint} className={className}>
      <div className="relative">
        <Input
          type="number"
          value={String(value)}
          min={min}
          max={max}
          step={step}
          onChange={(e) => {
            const n = Number(e.target.value);
            if (Number.isFinite(n)) onChange(n);
          }}
          className={suffix ? 'pr-12' : undefined}
        />
        {suffix && <span className="subtle absolute right-3 top-1/2 -translate-y-1/2 text-xs">{suffix}</span>}
      </div>
    </Field>
  );
}

export function SelectField<T extends string>({
  label,
  value,
  onChange,
  options,
  hint,
  className,
}: {
  label: string;
  value: T;
  onChange: (v: T) => void;
  options: Array<{ value: T; label: string }>;
  hint?: ReactNode;
  className?: string;
}): ReactNode {
  return (
    <Field label={label} hint={hint} className={className}>
      <Select value={value} onChange={(e) => onChange(e.target.value as T)} className="w-full">
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </Select>
    </Field>
  );
}

export function Toggle({
  label,
  checked,
  onChange,
  hint,
  disabled,
}: {
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  hint?: ReactNode;
  disabled?: boolean;
}): ReactNode {
  const id = useId();
  return (
    <div className="flex items-start gap-3">
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={clsx(
          'mt-0.5 h-5 w-9 shrink-0 rounded-full transition disabled:opacity-50',
          checked ? 'bg-[var(--color-accent)]' : 'bg-[var(--border-strong)]',
        )}
      >
        <span
          className={clsx(
            'block size-4 rounded-full bg-white shadow transition-transform',
            checked ? 'translate-x-4' : 'translate-x-0.5',
          )}
        />
      </button>
      <label htmlFor={id} className="min-w-0 cursor-pointer select-none">
        <span className="block text-xs font-medium">{label}</span>
        {hint && <span className="subtle block text-[11px] leading-relaxed">{hint}</span>}
      </label>
    </div>
  );
}

/**
 * Write-only secret input. An already-stored secret shows as a mask that is
 * submitted back unchanged, so editing other fields never risks clearing it.
 */
export function SecretField({
  label,
  value,
  onChange,
  isSet,
  hint,
  placeholder,
  required,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  isSet: boolean;
  hint?: ReactNode;
  placeholder?: string;
  required?: boolean;
}): ReactNode {
  const masked = value === SECRET_MASK;
  const [reveal, setReveal] = useState(false);

  return (
    <Field
      label={label}
      required={required}
      hint={
        masked ? (
          <>
            A value is stored and will be kept. Choose <strong>Replace</strong> to enter a new one.
          </>
        ) : (
          hint
        )
      }
    >
      <div className="flex gap-2">
        <div className="relative flex-1">
          <Lock size={13} className="subtle absolute left-2.5 top-1/2 -translate-y-1/2" aria-hidden />
          <Input
            type={masked || reveal ? 'text' : 'password'}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            placeholder={placeholder}
            readOnly={masked}
            spellCheck={false}
            autoComplete="off"
            className={clsx('pl-8', masked && 'cursor-default')}
          />
        </div>
        {masked ? (
          <button
            type="button"
            onClick={() => onChange('')}
            className="muted shrink-0 rounded-lg border border-[var(--border-strong)] px-2.5 text-xs transition hover:bg-[var(--card-hover)] hover:text-[var(--fg)]"
          >
            Replace
          </button>
        ) : (
          <>
            <button
              type="button"
              onClick={() => setReveal((r) => !r)}
              aria-label={reveal ? 'Hide value' : 'Show value'}
              className="muted shrink-0 rounded-lg border border-[var(--border-strong)] px-2.5 transition hover:bg-[var(--card-hover)] hover:text-[var(--fg)]"
            >
              <Eye size={13} aria-hidden />
            </button>
            {isSet && (
              <button
                type="button"
                onClick={() => onChange(SECRET_MASK)}
                className="muted shrink-0 rounded-lg border border-[var(--border-strong)] px-2.5 text-xs transition hover:bg-[var(--card-hover)] hover:text-[var(--fg)]"
              >
                Cancel
              </button>
            )}
          </>
        )}
      </div>
    </Field>
  );
}

/** Editor for the glob lists used by alert rule scoping. */
export function TagsField({
  label,
  values,
  onChange,
  hint,
  placeholder = 'Add pattern…',
}: {
  label: string;
  values: string[];
  onChange: (v: string[]) => void;
  hint?: ReactNode;
  placeholder?: string;
}): ReactNode {
  const [draft, setDraft] = useState('');

  const add = (): void => {
    const v = draft.trim();
    if (!v || values.includes(v)) return;
    onChange([...values, v]);
    setDraft('');
  };

  return (
    <Field label={label} hint={hint}>
      <div className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg)] p-1.5">
        <div className="flex flex-wrap gap-1.5">
          {values.map((v) => (
            <span
              key={v}
              className="inline-flex items-center gap-1 rounded bg-[var(--card-hover)] px-1.5 py-0.5 font-mono text-[11px]"
            >
              {v}
              <button
                type="button"
                onClick={() => onChange(values.filter((x) => x !== v))}
                aria-label={`Remove ${v}`}
                className="subtle hover:text-[var(--color-crit)]"
              >
                <X size={11} aria-hidden />
              </button>
            </span>
          ))}
          <span className="flex min-w-[120px] flex-1 items-center gap-1">
            <input
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ',') {
                  e.preventDefault();
                  add();
                }
              }}
              onBlur={add}
              placeholder={placeholder}
              spellCheck={false}
              className="w-full bg-transparent px-1 py-0.5 text-xs outline-none placeholder:text-[var(--fg-subtle)]"
            />
            {draft && (
              <button type="button" onClick={add} aria-label="Add" className="subtle hover:text-[var(--fg)]">
                <Plus size={12} aria-hidden />
              </button>
            )}
          </span>
        </div>
      </div>
    </Field>
  );
}

/** Free-form key/value editor, used for HTTP check headers. */
export function KeyValueField({
  label,
  values,
  onChange,
  hint,
  valueIsSecret = false,
}: {
  label: string;
  values: Record<string, string>;
  onChange: (v: Record<string, string>) => void;
  hint?: ReactNode;
  valueIsSecret?: boolean;
}): ReactNode {
  const entries = Object.entries(values);

  const setKey = (oldKey: string, newKey: string): void => {
    const next: Record<string, string> = {};
    for (const [k, v] of entries) next[k === oldKey ? newKey : k] = v;
    onChange(next);
  };

  return (
    <Field label={label} hint={hint}>
      <div className="space-y-1.5">
        {entries.map(([k, v]) => (
          <div key={k} className="flex gap-1.5">
            <Input value={k} onChange={(e) => setKey(k, e.target.value)} placeholder="Header" className="flex-1" />
            <Input
              type={valueIsSecret && v === SECRET_MASK ? 'text' : valueIsSecret ? 'password' : 'text'}
              value={v}
              onChange={(e) => onChange({ ...values, [k]: e.target.value })}
              placeholder="Value"
              className="flex-1"
            />
            <button
              type="button"
              onClick={() => {
                const next = { ...values };
                delete next[k];
                onChange(next);
              }}
              aria-label={`Remove ${k}`}
              className="subtle shrink-0 rounded-lg border border-[var(--border-strong)] px-2 hover:text-[var(--color-crit)]"
            >
              <X size={13} aria-hidden />
            </button>
          </div>
        ))}
        <button
          type="button"
          onClick={() => onChange({ ...values, '': '' })}
          className="muted flex items-center gap-1 rounded-lg border border-dashed border-[var(--border-strong)] px-2 py-1 text-xs transition hover:text-[var(--fg)]"
        >
          <Plus size={12} aria-hidden /> Add header
        </button>
      </div>
    </Field>
  );
}

/** Comma-separated integer list, used for the expected HTTP status codes. */
export function NumberListField({
  label,
  values,
  onChange,
  hint,
}: {
  label: string;
  values: number[];
  onChange: (v: number[]) => void;
  hint?: ReactNode;
}): ReactNode {
  const [text, setText] = useState(values.join(', '));

  return (
    <Field label={label} hint={hint}>
      <Input
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          const parsed = e.target.value
            .split(',')
            .map((s) => Number(s.trim()))
            .filter((n) => Number.isInteger(n) && n > 0);
          onChange(parsed);
        }}
        placeholder="200, 204, 301"
        spellCheck={false}
      />
    </Field>
  );
}

/** Two-column grid for form fields; collapses on narrow screens. */
export function FormGrid({ children, cols = 2 }: { children: ReactNode; cols?: 1 | 2 }): ReactNode {
  return <div className={clsx('grid gap-3', cols === 2 && 'sm:grid-cols-2')}>{children}</div>;
}
