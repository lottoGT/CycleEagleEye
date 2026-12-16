import { offRouteText } from './liveState.js';
import { useState } from 'react';
import type { Board } from './board.js';
import type { PortraitSplitState } from './layout.js';
import { readPreference, writePreference } from './mobileLayout.js';

export function showMobileRanking(mobile: boolean, split: PortraitSplitState) {
  return mobile && (split === 'quarter' || split === 'map-full');
}

const COLLAPSED_KEY = 'cgel.spectator.mobileRankingCollapsed';

export function MobileRanking({ board, selectedRiderId, onPick }: {
  board: Board;
  selectedRiderId: string | null;
  onPick: (id: string) => void;
}) {
  const [collapsed, setCollapsed] = useState(() => readPreference(COLLAPSED_KEY) === 'true');
  const rows = board.sections.flatMap(section => section.rows)
    .sort((a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity)).slice(0, 5);
  return (
    <aside className="sp-mobile-ranking" aria-label="精簡名次">
      <button type="button" className="sp-mini-toggle" aria-expanded={!collapsed}
        aria-label={collapsed ? '展開精簡名次' : '收合精簡名次'}
        onClick={() => {
          setCollapsed(!collapsed);
          writePreference(COLLAPSED_KEY, String(!collapsed));
        }}>
        <span aria-hidden="true">🏆</span> {collapsed ? board.total : '名次'}
        <span aria-hidden="true">{collapsed ? '▾' : '▴'}</span>
      </button>
      {!collapsed && <>
        <ol>{rows.map(row => (
          <li key={row.rider.id}>
            <button type="button" disabled={!row.state} aria-pressed={row.rider.id === selectedRiderId}
              onClick={() => onPick(row.rider.id)}>
              <b>{row.rank ?? '–'}</b>
              <span className="sp-mini-name">{row.rider.name}</span>
              <span>{row.gap ?? (row.state ? '—' : '未定位')}</span>
              {row.signal && <span className="sp-position-note">{row.signal}</span>}
              {offRouteText(row.state) && <span className="sp-position-note">{offRouteText(row.state)}</span>}
            </button>
          </li>
        ))}</ol>
        {board.total > rows.length && <small>＋{board.total - rows.length} 人</small>}
      </>}
    </aside>
  );
}
