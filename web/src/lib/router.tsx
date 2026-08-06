import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from 'react';

/**
 * A ~100-line History-API router. The app has a handful of static routes and
 * one parameterised route, which does not justify a routing dependency (and
 * the obvious candidate carries a long tail of open-redirect advisories).
 */

interface RouterValue {
  path: string;
  navigate: (to: string, opts?: { replace?: boolean }) => void;
}

const RouterContext = createContext<RouterValue | null>(null);

const listeners = new Set<() => void>();

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function notify(): void {
  for (const fn of listeners) fn();
}

function getPath(): string {
  return window.location.pathname || '/';
}

if (typeof window !== 'undefined') {
  window.addEventListener('popstate', notify);
}

export function RouterProvider({ children }: { children: ReactNode }): ReactNode {
  const path = useSyncExternalStore(subscribe, getPath, () => '/');

  const navigate = useCallback((to: string, opts?: { replace?: boolean }) => {
    // Only ever navigate within this origin — never let a path turn into an
    // off-site redirect via "//evil.com" or a "javascript:" target.
    const safe = sanitizePath(to);
    if (safe === getPath()) return;
    if (opts?.replace) window.history.replaceState(null, '', safe);
    else window.history.pushState(null, '', safe);
    notify();
    window.scrollTo(0, 0);
  }, []);

  const value = useMemo(() => ({ path, navigate }), [path, navigate]);
  return <RouterContext.Provider value={value}>{children}</RouterContext.Provider>;
}

export function useRouter(): RouterValue {
  const ctx = useContext(RouterContext);
  if (!ctx) throw new Error('useRouter must be used inside <RouterProvider>');
  return ctx;
}

/**
 * Rejects anything that is not a same-origin absolute path: protocol-relative
 * URLs, absolute URLs, and control characters all collapse to "/".
 */
export function sanitizePath(to: string): string {
  const trimmed = to.trim();
  if (!trimmed.startsWith('/')) return '/';
  // "//host" and "/\host" are both reinterpreted as protocol-relative by browsers.
  if (/^\/[/\\]/.test(trimmed)) return '/';
  // Control characters can be used to smuggle a different target past checks.
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return '/';
  return trimmed;
}

export interface RouteMatch {
  params: Record<string, string>;
}

/**
 * Matches a pattern like `/containers/:hostId/:name` against the current path.
 * A trailing `*` captures the rest of the path into `params.rest`.
 */
export function matchRoute(pattern: string, path: string): RouteMatch | null {
  const patternParts = pattern.split('/').filter(Boolean);
  const pathParts = path.split('/').filter(Boolean);
  const params: Record<string, string> = {};

  for (let i = 0; i < patternParts.length; i++) {
    const p = patternParts[i]!;
    if (p === '*') {
      params.rest = pathParts.slice(i).map(decodeSegment).join('/');
      return { params };
    }
    const segment = pathParts[i];
    if (segment === undefined) return null;
    if (p.startsWith(':')) params[p.slice(1)] = decodeSegment(segment);
    else if (p !== segment) return null;
  }

  if (pathParts.length !== patternParts.length) return null;
  return { params };
}

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

export function Link({
  to,
  children,
  className,
  onClick,
  ...rest
}: {
  to: string;
  children: ReactNode;
  className?: string;
  onClick?: () => void;
} & Omit<React.AnchorHTMLAttributes<HTMLAnchorElement>, 'href' | 'onClick'>): ReactNode {
  const { navigate } = useRouter();
  const href = sanitizePath(to);

  return (
    <a
      href={href}
      className={className}
      onClick={(e) => {
        // Let the browser handle modified clicks (new tab, download, etc).
        if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        onClick?.();
        navigate(href);
      }}
      {...rest}
    >
      {children}
    </a>
  );
}

/** Updates document.title to reflect the current view. */
export function useDocumentTitle(title: string): void {
  useEffect(() => {
    document.title = title ? `${title} · NOC` : 'NOC';
  }, [title]);
}
