import { useEffect, useState, type ComponentType, type ReactNode } from 'react';
import { Link, navigate, usePathname } from '../../router.js';
import { Spinner, toast } from '../../ui/index.js';
import { errorMessage, hostApi } from './api.js';
import { getKnownHost, setKnownHost } from './session.js';
import './host.css';
import { UpdateBanner, useUpdate, VersionBadge } from './UpdateUI.js';


export type Session = 'checking' | 'host' | 'guest' | { error: string };

export function useHostSession(): Session {
  const [session, setSession] = useState<Session>(() => {
    const known = getKnownHost();
    return known === null ? 'checking' : known ? 'host' : 'guest';
  });
  useEffect(() => {
    if (getKnownHost() !== null) return;
    let alive = true;
    hostApi
      .me()
      .then((me) => {
        setKnownHost(me.host);
        if (alive) setSession(me.host ? 'host' : 'guest');
      })
      .catch((err) => alive && setSession({ error: errorMessage(err) }));
    return () => {
      alive = false;
    };
  }, []);
  return session;
}

export function CenteredStatus({ session }: { session: Session }) {
  return (
    <main className="host-center">
      {typeof session === 'object' ? (
        <p className="host-error-text">{session.error}</p>
      ) : (
        <Spinner label="載入中" />
      )}
    </main>
  );
}

const NAV = [
  { href: '/host/events', label: '活動', match: (p: string) => p === '/host' || p.startsWith('/host/events') },
  { href: '/host/ride-log', label: '騎乘紀錄', match: (p: string) => p.startsWith('/host/ride-log') },
  { href: '/routes', label: '路線', match: (p: string) => p.startsWith('/routes') },
  {
    href: '/host/setup',
    label: '設定',
    match: (p: string) => p.startsWith('/host/setup') || p.startsWith('/host/settings'),
  },
];

/** 主辦人頁面的外框：頂部導覽＋登入檢查。沒登入就導回登入頁。 */
export function HostShell({ children }: { children: ReactNode }) {
  const session = useHostSession();
  const pathname = usePathname();
  const [loggingOut, setLoggingOut] = useState(false);

  useEffect(() => {
    if (session === 'guest') navigate('/host', { replace: true });
  }, [session]);

  const logout = async () => {
    setLoggingOut(true);
    try {
      await hostApi.logout();
      setKnownHost(false);
      navigate('/host', { replace: true });
    } catch (err) {
      toast(`登出失敗：${errorMessage(err)}`, 'error');
      setLoggingOut(false);
    }
  };

  if (session !== 'host') return <CenteredStatus session={session} />;
  return <HostFrame pathname={pathname} loggingOut={loggingOut} onLogout={() => void logout()}>{children}</HostFrame>;
}

function HostFrame({
  pathname,
  loggingOut,
  onLogout,
  children,
}: {
  pathname: string;
  loggingOut: boolean;
  onLogout: () => void;
  children: ReactNode;
}) {
  const update = useUpdate();
  return (
    <div className="host-app">
      <header className="host-topbar">
        <Link href="/host/events" className="host-brand">
          CycleEagleEye
        </Link>
        <nav className="host-nav" aria-label="主辦人">
          {NAV.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className="host-nav-link"
              aria-current={item.match(pathname) ? 'page' : undefined}
            >
              {item.label}
            </Link>
          ))}
        </nav>
        <VersionBadge controls={update} />
        <button type="button" className="host-logout" onClick={onLogout} disabled={loggingOut}>
          登出
        </button>
      </header>
      <UpdateBanner controls={update} />
      {children}
    </div>
  );
}

/** 給 routes.tsx 用：把頁面包進主辦人外框 */
export function withHostShell(Page: ComponentType) {
  return function Shelled() {
    return (
      <HostShell>
        <Page />
      </HostShell>
    );
  };
}
