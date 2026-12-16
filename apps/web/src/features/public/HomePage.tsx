import { useEffect } from 'react';
import { navigate } from '../../router.js';
import { Panel } from '../../ui/index.js';
import { CenteredStatus, useHostSession } from '../host/HostShell.js';

export function NeutralHomeView() {
  return (
    <main
      style={{
        minHeight: '100dvh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 20,
      }}
    >
      <Panel className="public-home-card">
        <div style={{ width: 'min(400px, calc(100vw - 68px))', padding: '8px 6px' }}>
          <h1 style={{ margin: '0 0 8px', fontSize: 22 }}>CycleEagleEye</h1>
          <p style={{ margin: 0, color: 'var(--muted)' }}>
            請使用主辦人提供的邀請連結或觀戰連結。
          </p>
        </div>
      </Panel>
    </main>
  );
}

/** 首頁：已登入主辦人導到活動列表；未登入顯示中性頁面，不導到 /host */
export default function HomePage() {
  const session = useHostSession();

  useEffect(() => {
    document.title = 'CycleEagleEye';
  }, []);

  useEffect(() => {
    if (session === 'host') navigate('/host/events', { replace: true });
  }, [session]);

  if (session === 'checking' || session === 'host') {
    return <CenteredStatus session={session} />;
  }

  return <NeutralHomeView />;
}
