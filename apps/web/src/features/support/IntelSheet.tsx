import { useRef, type PointerEvent, type ReactNode } from 'react';
import { windDirectionName, type CctvCamera, type RoutePoint } from '@cgel/shared';
import { ChatComposer, ChatMessageList } from '../chat/index.js';
import { IntelCctvPanel } from '../map-data/IntelCctvPanel.js';
import { IntelTrafficPanel } from '../map-data/IntelTrafficPanel.js';
import { RoadAlertsPanel } from '../map-data/RoadAlertsPanel.js';
import { WeatherPanel } from '../map-data/WeatherPanel.js';
import { WeatherStrip } from '../map-data/WeatherStrip.js';
import { km } from '../map-data/present.js';
import '../map-data/mapData.css';
import '../map-data/intelDashboard.css';
import type { useSupportIntel } from './useSupportIntel.js';

const tabs = { riders: '車手', chat: '聊天', cctv: 'CCTV', weather: '天氣／風', traffic: '路況' };
export type Tab = keyof typeof tabs;

interface Props {
  tab: Tab;
  height: number;
  desktop: boolean;
  onSelect: (tab: Tab) => void;
  onResize: (height: number) => void;
  intel: ReturnType<typeof useSupportIntel>;
  ended: boolean;
  points: RoutePoint[];
  currentDistM: number | null;
  highlighted: { id: string; key: number } | null;
  onLocate: (camera: Pick<CctvCamera, 'lat' | 'lng' | 'id'>) => void;
  children: ReactNode;
}

export function IntelSheet({
  tab, height, desktop, onSelect, onResize, intel, ended, points, currentDistM, highlighted, onLocate, children,
}: Props) {
  const drag = useRef<{ y: number; height: number; moved: boolean } | null>(null);
  const suppressClick = useRef(false);
  const open = desktop || height > 0;
  const { chat, data, alerts, traffic } = intel;
  const samples = data.weather.data?.samples ?? [];

  function move(e: PointerEvent) {
    const start = drag.current;
    if (!start) return;
    const dy = start.y - e.clientY;
    if (!start.moved && Math.abs(dy) < 6) return;
    start.moved = true;
    onResize(Math.max(0, Math.min(76, start.height + dy * 100 / window.innerHeight)));
  }

  function content() {
    if (tab === 'riders') return children;
    if (tab === 'chat') return (
      <div className="sv-chat">
        <ChatMessageList messages={chat.messages} variant="panel" loadError={chat.loadError}
          onRetryLoad={chat.reload} emptyText={chat.loaded ? '還沒有聊天訊息' : '載入聊天紀錄…'} />
        <ChatComposer onSend={chat.send} requireNickname={false} windowClosed={ended} placeholder="以補給車身分發言…" />
      </div>
    );
    if (points.length < 2) return <p>這場活動沒有設定路線，無法顯示沿線情報。</p>;
    if (tab === 'cctv') return (
      <IntelCctvPanel slot={data.cctv} currentDistM={currentDistM} twoColumns={false}
        highlightedCamera={highlighted} onSelectCamera={onLocate} />
    );
    if (tab === 'weather') return (
      <>
        {samples.length > 0 && <>
          <WeatherStrip points={points} samples={samples} currentDistM={currentDistM} />
          <ul className="sv-wind" aria-label="沿線風向與風速">
            {samples.map((s, i) => (
              <li key={i}>
                <span>{km(s.routeDistM)} · {s.stationName ?? (s.kind === 'forecast' ? '預報' : '觀測')}</span>
                <strong>{s.windFromDeg == null ? '無風向資料' : windDirectionName(s.windFromDeg)}</strong>
                <span>{s.windSpeedMps == null ? '無風速資料' : `${s.windSpeedMps.toFixed(1)} m/s`}</span>
              </li>
            ))}
          </ul>
        </>}
        <WeatherPanel slot={data.weather} points={points} currentDistM={currentDistM} />
      </>
    );
    return (
      <>
        <h2>即時車流</h2>
        <IntelTrafficPanel points={points} trafficSlot={traffic} roadAlerts={alerts.data} />
        <RoadAlertsPanel slot={alerts} onReload={alerts.reload} variant="intel" />
      </>
    );
  }

  return (
    <aside className="sv-sheet" aria-label="沿線情報" style={desktop || !height ? undefined : { height: `${height}dvh` }}>
      <nav className="sv-tabs" aria-label="情報分頁"
        onPointerDown={e => {
          if (desktop || e.button !== 0 || !e.isPrimary) return;
          suppressClick.current = false;
          drag.current = { y: e.clientY, height: height || 100 * e.currentTarget.offsetHeight / window.innerHeight, moved: false };
          (e.target as HTMLElement).setPointerCapture(e.pointerId);
        }}
        onPointerMove={move}
        onPointerCancel={() => { drag.current = null; }}
        onPointerUp={() => {
          suppressClick.current = !!drag.current?.moved;
          if (drag.current?.moved && height < 24) onResize(0);
          drag.current = null;
        }}
        onClickCapture={e => {
          if (suppressClick.current && e.detail) e.stopPropagation();
          suppressClick.current = false;
        }}
        onClick={e => {
          if (e.target === e.currentTarget && !desktop) onResize(open ? 0 : 36);
        }}>
        {(Object.keys(tabs) as Tab[]).map(key => (
          <button key={key} aria-expanded={open && key === tab}
            onClick={() => onSelect(key)}>{tabs[key]}</button>
        ))}
      </nav>
      {open && <div className="sv-panel" key={tab}>{content()}</div>}
    </aside>
  );
}
