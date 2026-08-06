import { useEffect, useState, type ReactNode } from 'react';
import clsx from 'clsx';
import {
  Activity,
  Bell,
  Boxes,
  LayoutDashboard,
  LogOut,
  Menu,
  Moon,
  Radio,
  Server,
  Settings,
  Sun,
  X,
} from 'lucide-react';
import { Link, useRouter } from '../lib/router';
import { StatusDot, type StatusTone } from './ui';
import type { ConnectionState } from '../hooks/useLive';
import type { Alert } from '../api/types';

const NAV = [
  { to: '/', label: 'Overview', icon: LayoutDashboard },
  { to: '/containers', label: 'Containers', icon: Boxes },
  { to: '/hosts', label: 'Hosts', icon: Server },
  { to: '/checks', label: 'Checks', icon: Radio },
  { to: '/alerts', label: 'Alerts', icon: Bell },
  { to: '/events', label: 'Events', icon: Activity },
  { to: '/settings', label: 'Settings', icon: Settings },
] as const;

const CONNECTION_TONE: Record<ConnectionState, StatusTone> = {
  live: 'ok',
  connecting: 'idle',
  reconnecting: 'warn',
  offline: 'crit',
};

const CONNECTION_LABEL: Record<ConnectionState, string> = {
  live: 'Live',
  connecting: 'Connecting',
  reconnecting: 'Reconnecting',
  offline: 'Offline',
};

export function Layout({
  children,
  connection,
  alerts,
  username,
  onLogout,
}: {
  children: ReactNode;
  connection: ConnectionState;
  alerts: Alert[];
  username: string | null;
  onLogout: () => void;
}): ReactNode {
  const { path } = useRouter();
  const [menuOpen, setMenuOpen] = useState(false);
  const [dark, setDark] = useState(() => document.documentElement.classList.contains('dark'));

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    try {
      localStorage.setItem('noc-theme', dark ? 'dark' : 'light');
    } catch {
      /* private browsing */
    }
  }, [dark]);

  // Close the mobile drawer whenever the route changes.
  useEffect(() => setMenuOpen(false), [path]);

  const critical = alerts.filter((a) => a.severity === 'critical').length;
  const warnings = alerts.filter((a) => a.severity === 'warning').length;

  const isActive = (to: string): boolean => (to === '/' ? path === '/' : path.startsWith(to));

  const navLinks = (
    <nav className="flex flex-col gap-0.5" aria-label="Main">
      {NAV.map(({ to, label, icon: Icon }) => {
        const active = isActive(to);
        const badge = to === '/alerts' && alerts.length > 0 ? alerts.length : null;
        return (
          <Link
            key={to}
            to={to}
            aria-current={active ? 'page' : undefined}
            className={clsx(
              'flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm transition',
              active
                ? 'bg-[color-mix(in_srgb,var(--color-accent)_14%,transparent)] font-medium text-[var(--color-accent)]'
                : 'muted hover:bg-[var(--card-hover)] hover:text-[var(--fg)]',
            )}
          >
            <Icon size={16} className="shrink-0" aria-hidden />
            <span className="flex-1">{label}</span>
            {badge !== null && (
              <span
                className={clsx(
                  'rounded-full px-1.5 py-0.5 text-[10px] font-semibold tabular-nums',
                  critical > 0
                    ? 'bg-[var(--color-crit)] text-white'
                    : 'bg-[var(--color-warn)] text-black/80',
                )}
              >
                {badge}
              </span>
            )}
          </Link>
        );
      })}
    </nav>
  );

  return (
    <div className="min-h-dvh">
      {/* Desktop sidebar */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-56 flex-col border-r bg-[var(--card)] px-3 py-4 lg:flex">
        <Brand />
        <div className="mt-6 flex-1">{navLinks}</div>
        <SidebarFooter
          connection={connection}
          critical={critical}
          warnings={warnings}
          dark={dark}
          onToggleTheme={() => setDark((d) => !d)}
          username={username}
          onLogout={onLogout}
        />
      </aside>

      {/* Mobile drawer */}
      {menuOpen && (
        <div className="fixed inset-0 z-40 lg:hidden" onClick={() => setMenuOpen(false)}>
          <div className="absolute inset-0 bg-black/50 backdrop-blur-sm" />
          <aside
            className="absolute inset-y-0 left-0 flex w-64 flex-col border-r bg-[var(--card)] px-3 py-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <Brand />
              <button onClick={() => setMenuOpen(false)} aria-label="Close menu" className="muted p-1">
                <X size={18} aria-hidden />
              </button>
            </div>
            <div className="mt-6 flex-1">{navLinks}</div>
            <SidebarFooter
              connection={connection}
              critical={critical}
              warnings={warnings}
              dark={dark}
              onToggleTheme={() => setDark((d) => !d)}
              username={username}
              onLogout={onLogout}
            />
          </aside>
        </div>
      )}

      {/* Mobile top bar */}
      <header className="sticky top-0 z-20 flex items-center justify-between gap-3 border-b bg-[var(--card)]/95 px-4 py-3 backdrop-blur lg:hidden">
        <button onClick={() => setMenuOpen(true)} aria-label="Open menu" className="muted -ml-1 p-1">
          <Menu size={20} aria-hidden />
        </button>
        <Brand compact />
        <div className="flex items-center gap-2">
          <StatusDot
            tone={CONNECTION_TONE[connection]}
            pulse={connection === 'live'}
            title={CONNECTION_LABEL[connection]}
          />
        </div>
      </header>

      <main className="px-4 py-5 sm:px-6 lg:ml-56 lg:px-8 lg:py-7">
        <div className="mx-auto max-w-[1600px]">{children}</div>
      </main>
    </div>
  );
}

function Brand({ compact = false }: { compact?: boolean }): ReactNode {
  return (
    <Link to="/" className="flex items-center gap-2.5 px-1">
      <span className="grid size-8 place-items-center rounded-lg bg-[var(--color-accent)]/12 ring-1 ring-[var(--color-accent)]/30">
        <Activity size={17} className="text-[var(--color-accent)]" aria-hidden />
      </span>
      {!compact && (
        <span>
          <span className="block text-sm font-semibold leading-tight tracking-tight">NOC</span>
          <span className="subtle block text-[10px] leading-tight">Home lab operations</span>
        </span>
      )}
    </Link>
  );
}

function SidebarFooter({
  connection,
  critical,
  warnings,
  dark,
  onToggleTheme,
  username,
  onLogout,
}: {
  connection: ConnectionState;
  critical: number;
  warnings: number;
  dark: boolean;
  onToggleTheme: () => void;
  username: string | null;
  onLogout: () => void;
}): ReactNode {
  return (
    <div className="space-y-2 border-t pt-3">
      <div className="flex items-center gap-2 px-2 text-xs">
        <StatusDot tone={CONNECTION_TONE[connection]} pulse={connection === 'live'} />
        <span className="muted flex-1">{CONNECTION_LABEL[connection]}</span>
        {critical > 0 && <span className="font-medium text-[var(--color-crit)]">{critical} crit</span>}
        {critical === 0 && warnings > 0 && <span className="font-medium text-[var(--color-warn)]">{warnings} warn</span>}
      </div>

      <div className="flex items-center gap-1">
        <button
          onClick={onToggleTheme}
          className="muted flex flex-1 items-center gap-2 rounded-lg px-2 py-1.5 text-xs transition hover:bg-[var(--card-hover)] hover:text-[var(--fg)]"
          aria-label={dark ? 'Switch to light theme' : 'Switch to dark theme'}
        >
          {dark ? <Sun size={14} aria-hidden /> : <Moon size={14} aria-hidden />}
          {dark ? 'Light' : 'Dark'}
        </button>
        {username && (
          <button
            onClick={onLogout}
            className="muted flex items-center gap-2 rounded-lg px-2 py-1.5 text-xs transition hover:bg-[var(--card-hover)] hover:text-[var(--fg)]"
            title={`Sign out ${username}`}
          >
            <LogOut size={14} aria-hidden />
            Sign out
          </button>
        )}
      </div>
    </div>
  );
}
