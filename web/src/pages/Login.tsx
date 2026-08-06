import { useState, type FormEvent, type ReactNode } from 'react';
import { Activity, AlertCircle, Lock, User } from 'lucide-react';
import { api } from '../api/client';
import { Button, Card, Input } from '../components/ui';
import { useDocumentTitle } from '../lib/router';

export function Login({ onSuccess }: { onSuccess: () => void }): ReactNode {
  useDocumentTitle('Sign in');
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.login(username, password);
      onSuccess();
    } catch (err) {
      setError((err as Error).message);
      setPassword('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid min-h-dvh place-items-center px-4 py-10">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex flex-col items-center text-center">
          <span className="mb-3 grid size-12 place-items-center rounded-xl bg-[var(--color-accent)]/12 ring-1 ring-[var(--color-accent)]/30">
            <Activity size={24} className="text-[var(--color-accent)]" aria-hidden />
          </span>
          <h1 className="text-lg font-semibold tracking-tight">NOC</h1>
          <p className="muted mt-1 text-xs">Home lab network operations centre</p>
        </div>

        <Card>
          <form onSubmit={(e) => void submit(e)} className="space-y-3">
            <div>
              <label htmlFor="username" className="muted mb-1 block text-xs font-medium">
                Username
              </label>
              <div className="relative">
                <User size={14} className="subtle absolute left-2.5 top-1/2 -translate-y-1/2" aria-hidden />
                <Input
                  id="username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  autoComplete="username"
                  autoCapitalize="off"
                  spellCheck={false}
                  required
                  className="pl-8"
                />
              </div>
            </div>

            <div>
              <label htmlFor="password" className="muted mb-1 block text-xs font-medium">
                Password
              </label>
              <div className="relative">
                <Lock size={14} className="subtle absolute left-2.5 top-1/2 -translate-y-1/2" aria-hidden />
                <Input
                  id="password"
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete="current-password"
                  required
                  autoFocus
                  className="pl-8"
                />
              </div>
            </div>

            {error && (
              <p
                role="alert"
                className="flex items-start gap-1.5 rounded-lg bg-[color-mix(in_srgb,var(--color-crit)_12%,transparent)] px-2.5 py-2 text-xs text-[var(--color-crit)]"
              >
                <AlertCircle size={13} className="mt-px shrink-0" aria-hidden />
                {error}
              </p>
            )}

            <Button type="submit" variant="primary" loading={busy} className="w-full">
              Sign in
            </Button>
          </form>
        </Card>

        <p className="subtle mt-4 text-center text-[11px] leading-relaxed">
          Credentials are set with <code className="font-mono">NOC_USERNAME</code> and{' '}
          <code className="font-mono">NOC_PASSWORD_HASH</code>.
        </p>
      </div>
    </div>
  );
}
