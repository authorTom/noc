import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { api, ApiError } from './api/client';
import { Layout } from './components/Layout';
import { Card, EmptyState, ToastProvider } from './components/ui';
import { useLive } from './hooks/useLive';
import { matchRoute, RouterProvider, useRouter } from './lib/router';
import { Alerts } from './pages/Alerts';
import { Checks } from './pages/Checks';
import { ContainerDetail } from './pages/ContainerDetail';
import { Containers } from './pages/Containers';
import { Events } from './pages/Events';
import { Hosts } from './pages/Hosts';
import { Login } from './pages/Login';
import { Overview } from './pages/Overview';
import { Settings } from './pages/settings';
import { Compass, Loader2 } from 'lucide-react';

interface Session {
  username: string;
  authEnabled: boolean;
  readOnly: boolean;
}

export function App(): ReactNode {
  return (
    <ToastProvider>
      <RouterProvider>
        <Root />
      </RouterProvider>
    </ToastProvider>
  );
}

function Root(): ReactNode {
  const [session, setSession] = useState<Session | null>(null);
  const [checking, setChecking] = useState(true);

  const loadSession = useCallback(async () => {
    try {
      setSession(await api.me());
    } catch (err) {
      // 401 simply means "not signed in"; anything else is worth surfacing.
      if (!(err instanceof ApiError) || err.status !== 401) {
        console.error('Could not load session', err);
      }
      setSession(null);
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    void loadSession();
  }, [loadSession]);

  const logout = useCallback(async () => {
    try {
      await api.logout();
    } finally {
      setSession(null);
    }
  }, []);

  // The live feed only runs once there is a session to authorise the socket.
  const live = useLive(session !== null);

  if (checking) {
    return (
      <div className="grid min-h-dvh place-items-center">
        <Loader2 size={22} className="subtle animate-spin" aria-label="Loading" />
      </div>
    );
  }

  if (!session) return <Login onSuccess={() => void loadSession()} />;

  return (
    <Layout
      connection={live.connection}
      alerts={live.alerts}
      username={session.authEnabled ? session.username : null}
      onLogout={() => void logout()}
    >
      <Routes live={live} session={session} />
    </Layout>
  );
}

function Routes({ live, session }: { live: ReturnType<typeof useLive>; session: Session }): ReactNode {
  const { path } = useRouter();

  if (path === '/') return <Overview live={live} />;
  if (path === '/containers') return <Containers live={live} readOnly={session.readOnly} />;
  if (path === '/hosts') return <Hosts live={live} />;
  if (path === '/checks') return <Checks live={live} />;
  if (path === '/alerts') return <Alerts live={live} />;
  if (path === '/events') return <Events live={live} />;
  if (path === '/settings') return <Settings authEnabled={session.authEnabled} />;

  const detail = matchRoute('/containers/:hostId/:name', path);
  if (detail) {
    return (
      <ContainerDetail
        live={live}
        hostId={detail.params.hostId ?? ''}
        name={detail.params.name ?? ''}
        readOnly={session.readOnly}
      />
    );
  }

  return (
    <Card>
      <EmptyState icon={Compass} title="Page not found" description={`Nothing is routed at ${path}.`} />
    </Card>
  );
}
