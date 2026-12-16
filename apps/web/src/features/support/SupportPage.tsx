import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  API, projectOntoRoute, ServerMessage, type LatLng, WS_PATH, type ClientMessage, type RoomSnapshot, type SupportJoinResponse,
} from '@cgel/shared';
import { nearbyRiders } from './riders.js';
import { TraccarSetup } from '../rider/TraccarSetup.js';
import { post, sharingView } from './sharing.js';
import SupportMap from './SupportMap.js';
import { IntelSheet, type Tab } from './IntelSheet.js';
import { useSupportIntel } from './useSupportIntel.js';
import './support.css';

export default function SupportPage() {
  const [vehicle, setVehicle] = useState<SupportJoinResponse | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let alive = true;
    // 憑證只放在 fragment，HTTP 請求路徑和地圖 Referer 都不會帶上。
    const inviteToken = window.location.hash.slice(1);
    if (!inviteToken) {
      setError('邀請連結不完整，請向主辦人索取補給車連結。');
      return;
    }
    const reload = () => window.location.reload();
    window.addEventListener('hashchange', reload);
    queueMicrotask(() => {
      if (!alive) return;
      post<SupportJoinResponse>(API.supportJoin, { inviteToken })
        .then(data => { if (alive) setVehicle(data); })
        .catch(err => { if (alive) setError(err.message); });
    });
    return () => {
      alive = false;
      window.removeEventListener('hashchange', reload);
    };
  }, []);

  if (!vehicle) return <main className="shell">{error || '正在開啟補給車邀請…'}</main>;
  return <VehiclePage vehicle={vehicle} />;
}

function VehiclePage({ vehicle }: { vehicle: SupportJoinResponse }) {
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [showSetup, setShowSetup] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [ended, setEnded] = useState(false);
  const [clockOffset, setClockOffset] = useState(0);
  const [snapshot, setSnapshot] = useState<RoomSnapshot | null>(null);
  const [connected, setConnected] = useState(false);
  const [revoked, setRevoked] = useState(false);
  const [now, setNow] = useState(Date.now);
  const [desktop, setDesktop] = useState(() => window.innerWidth >= 900);
  const [height, setHeight] = useState(0);
  const [tab, setTab] = useState<Tab>('riders');
  const [full, setFull] = useState(false);
  const [highlighted, setHighlighted] = useState<{ id: string; key: number } | null>(null);
  const [focus, setFocus] = useState<LatLng | null>(null);
  const showTraffic = tab === 'traffic' && (desktop || height > 0) && !full && !showSetup;
  const intel = useSupportIntel(vehicle, revoked, showTraffic, ended);
  const { receive } = intel;
  const sharing = startedAt !== null;
  const view = sharingView(snapshot, vehicle.id, ended || revoked ? null : startedAt, now, now + clockOffset);
  const { lat, lng, ts } = view.position ?? {};
  const position = useMemo(() => lat != null && lng != null && ts != null ? { lat, lng, ts } : undefined,
    [lat, lng, ts]);
  const rows = useMemo(() => nearbyRiders(snapshot, vehicle.points, position),
    [snapshot, vehicle.points, position]);

  const currentDistM = useMemo(() => position
    ? projectOntoRoute(vehicle.points, position, position)?.routeDistM ?? null : null, [vehicle.points, position]);

  useEffect(() => {
    const resize = () => setDesktop(window.innerWidth >= 900);
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') setFull(false); };
    window.addEventListener('resize', resize);
    window.addEventListener('keydown', escape);
    return () => {
      window.removeEventListener('resize', resize);
      window.removeEventListener('keydown', escape);
    };
  }, []);

  const openCamera = useCallback((id: string) => {
    setFull(false);
    setHighlighted(prev => ({ id, key: (prev?.key ?? 0) + 1 }));
    setTab('cctv');
    setHeight(h => Math.max(46, h));
  }, []);

  async function toggleSharing() {
    setPending(true);
    setError('');
    try {
      await post(API.supportSharing, { sharing: !sharing }, vehicle.supportToken);
      if (sharing) {
        setSnapshot(snap => snap && { ...snap, supportVehicles: snap.supportVehicles?.filter(v => v.id !== vehicle.id) });
      }
      setStartedAt(sharing ? null : Date.now());
    } catch (err) {
      // 網路中斷時，請求可能已送達。先提供下線操作，不能宣稱已停止分享。
      setStartedAt(previous => previous ?? Date.now());
      setError(`${(err as Error).message}。未能確認分享狀態，請重試下線。`);
    } finally {
      setPending(false);
    }
  }

  useEffect(() => {
    let closed = false;
    let socket: WebSocket;
    let retry: number;
    let deadline = vehicle.endsAt;
    function end() {
      closed = true;
      window.clearTimeout(retry);
      setEnded(true);
      socket?.close();
    }
    function connect() {
      if (closed) return;
      let firstSnapshot = true;
      const url = new URL(WS_PATH, location.href);
      url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
      socket = new WebSocket(url);
      socket.onopen = () => socket.send(JSON.stringify({
        type: 'hello', role: 'support', eventId: vehicle.eventId, token: vehicle.supportToken,
      } satisfies ClientMessage));
      socket.onmessage = e => {
        if (closed) return;
        const parsed = ServerMessage.safeParse(JSON.parse(e.data));
        if (!parsed.success) return;
        const msg = parsed.data;
        receive(msg, firstSnapshot && msg.type === 'snapshot');
        if (msg.type === 'snapshot') {
          firstSnapshot = false;
          const receivedAt = Date.now();
          setClockOffset(msg.snapshot.serverTime - receivedAt);
          setNow(receivedAt);
          setSnapshot(msg.snapshot);
          setConnected(true);
          deadline = receivedAt + msg.snapshot.endsAt - msg.snapshot.serverTime;
          if (msg.snapshot.status === 'ended') end();
        } else if (msg.type === 'ride_ended') end();
      };
      socket.onclose = e => {
        if (closed) return;
        setConnected(false);
        if (e.code === 1008 || e.code === 4410) {
          closed = true;
          setRevoked(true);
          setSnapshot(null);
        } else {
          retry = window.setTimeout(connect, 2500);
        }
      };
    }
    connect();
    const tick = window.setInterval(() => {
      setNow(Date.now());
      if (!closed && Date.now() >= deadline) end();
    }, 1000);
    // 分享由伺服器控制，鎖屏或離開頁面只斷開地圖連線。
    const leave = () => {
      closed = true;
      window.clearTimeout(retry);
      socket?.close();
    };
    const restore = (e: PageTransitionEvent) => { if (e.persisted) location.reload(); };
    window.addEventListener('pagehide', leave);
    window.addEventListener('pageshow', restore);
    return () => {
      window.removeEventListener('pagehide', leave);
      window.removeEventListener('pageshow', restore);
      window.clearInterval(tick);
      leave();
    };
  }, [vehicle, receive]);

  function toggleSetup(open: boolean) {
    setShowSetup(open);
    window.scrollTo(0, 0);
  }

  if (showSetup && !ended && !revoked) {
    return (
      <TraccarSetup support info={vehicle} onBack={() => toggleSetup(false)}>
        <div className="tg-receipt" role="status">
          {error || (view.phase === 'sharing' ? '✓ 已收到位置' : sharing
            ? '等待 Traccar 回報位置' : '目前已下線，回補給車頁按「開始分享」才會公開位置。')}
        </div>
      </TraccarSetup>
    );
  }

  const phase = ended ? 'ended' : revoked || error ? 'error' : view.phase;
  return (
    <main className="sv-page" data-full={full && !revoked && !ended}>
      <header className={`sv-banner sv-${phase}`}>
        <div role="status">
          <h1>{snapshot?.supportVehicles?.find(v => v.id === vehicle.id)?.name ?? vehicle.name}</h1>
          {ended ? '活動已結束，請關閉 Traccar 持續追蹤'
            : revoked ? '連結已失效或已在別處開啟，請向主辦人確認。'
            : error || (view.phase === 'sharing' ? `分享中 · ${view.seconds} 秒前回報`
            : view.phase === 'stale' ? '分享中，請檢查 Traccar 是否開啟'
            : view.phase === 'waiting' ? '分享中，等候 Traccar 回報'
            : '已下線 · 車手看不到你')}
        </div>
        {!ended && !revoked && <>
          <button className="sv-setup" aria-label="設定 Traccar" onClick={() => toggleSetup(true)}>
            <span aria-hidden>⚙</span> Traccar
          </button>
          <button className="sv-action" data-active={sharing} disabled={pending} onClick={() => void toggleSharing()}>
            {pending ? '確認中…' : sharing ? '停止分享' : '開始分享'}
          </button>
        </>}
      </header>
      {!revoked && <div className="sv-workspace" data-desktop={desktop}>
        <SupportMap rows={rows} points={vehicle.points} position={position} full={full}
          onToggleFull={() => setFull(v => !v)} focus={focus}
          data={intel.data} onCamera={openCamera} offline={!connected && !ended} />
        {!full && <IntelSheet tab={tab} height={height} desktop={desktop} onResize={setHeight}
          onSelect={key => {
            setTab(key);
            setHeight(h => key === tab && h ? 0 : h || 36);
          }}
          intel={intel} ended={ended} points={vehicle.points} currentDistM={currentDistM}
          highlighted={highlighted} onLocate={cam => setFocus({ lat: cam.lat, lng: cam.lng })}>
          <section className="sv-riders">
            <div className="sv-list-title"><h2>車手位置 · {rows.length}</h2><span>直線距離 · 近到遠</span></div>
            {!rows.length && <p>{connected ? '尚無車手加入' : '等待車手資料'}</p>}
            {rows.length > 0 && !position && !ended && <p>分享並收到 Traccar 位置後，顯示與各車手的距離。</p>}
            <ul>{rows.map(({ rider, state, distance, direction }) => (
              <li key={rider.id}>
                <i style={{ background: rider.color }} />
                <strong>{rider.name}</strong>
                <span>{!state ? '尚無位置' : state.trackingPaused ? '追蹤暫停' : !state.online ? '離線' : direction}</span>
                <b>{distance === null ? '—' : distance < 1000 ? `${Math.round(distance)} m` : `${(distance / 1000).toFixed(1)} km`}</b>
              </li>
            ))}</ul>
            <p>分享前請開啟 Traccar 持續追蹤。下線後可在 App 關閉追蹤以節省電量。</p>
          </section>
        </IntelSheet>}
      </div>}
    </main>
  );
}
