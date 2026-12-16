/**
 * 觀戰室下方資訊條：
 * - 路線模式（有路線且非自由騎）：顯示坡度剖面＋多位車手圓點（關注車手放大）＋右側「里程 / 總長」。
 * - 自由騎或沒有路線：顯示 T100 風格的集團差距條（單一集團顯示「全員同一集團」，多集團顯示距離差距）。
 */
import { Fragment, memo, useMemo, useState } from 'react';
import { sliceByDistance, type RiderGroup, type RoomSnapshot, type Route } from '@cgel/shared';
import { ElevationProfile } from '../god-eye/ElevationProfile.js';
import {
  buildGroupGapBar,
  computeProfileDistanceReadout,
  computeProfileRiderDots,
  nextProfileZoom,
  profileWindow,
  type ProfileZoom,
} from './broadcast.js';
import { matchGroup } from './camera.js';

export interface BroadcastBottomBarProps {
  route: Route | null;
  snapshot: RoomSnapshot | null;
  focusedRiderId: string | null;
  selectedGroup: readonly string[] | null;
  onPickRider: (riderId: string) => void;
  onPickGroup: (group: RiderGroup) => void;
}

export const BroadcastBottomBar = memo(function BroadcastBottomBar({
  route,
  snapshot,
  focusedRiderId,
  selectedGroup,
  onPickRider,
  onPickGroup,
}: BroadcastBottomBarProps) {
  const isFree = !route || snapshot?.rankingMode === 'free';
  const riderDots = useMemo(
    () => (route && !isFree ? computeProfileRiderDots(route.points, snapshot, focusedRiderId) : []),
    [route, isFree, snapshot, focusedRiderId],
  );
  const readout = useMemo(
    () => (route && !isFree ? computeProfileDistanceReadout(route, snapshot, focusedRiderId) : null),
    [route, isFree, snapshot, focusedRiderId],
  );
  const [zoom, setZoom] = useState<ProfileZoom>('全程');
  const { start, end } = profileWindow(zoom, route?.points[0]?.distM ?? 0,
    route?.points.at(-1)?.distM ?? 0, readout?.currentM ?? null);
  const profilePoints = useMemo(() => {
    if (!route || zoom === '全程') return route?.points ?? [];
    return sliceByDistance(route.points, start, end);
  }, [route, zoom, start, end]);
  const groupBar = useMemo(() => (isFree ? buildGroupGapBar(snapshot, 2) : null), [isFree, snapshot]);

  if (!isFree && route && readout) {
    return (
      <section className="sp-bottom-bar sp-bottom-profile" aria-label="坡度剖面與戰況里程">
        <div className="sp-profile-track">
          <ElevationProfile
            className="ge-profile-spectator"
            points={profilePoints}
            riders={riderDots.filter(dot => dot.distM >= start && dot.distM <= end)}
            onPickRider={onPickRider}
          />
          <div className="sp-profile-ticks" aria-label="剖面里程刻度">
            {[start, (start + end) / 2, end].map((m, index) => (
              <span key={index}>{(m / 1000).toFixed(1)} km</span>
            ))}
          </div>
        </div>
        <div className="sp-profile-readout">
          <button type="button" className="sp-profile-zoom"
            aria-label={`剖面比例：${zoom}，切換為${nextProfileZoom(zoom)}`}
            onClick={() => setZoom(nextProfileZoom(zoom))}>
            {zoom} <span aria-hidden="true">⌕</span>
          </button>
          {readout.subjectName ? (
            <span className="sp-profile-who">
              {readout.subjectColor ? (
                <span
                  className="sp-profile-swatch"
                  style={{ backgroundColor: readout.subjectColor }}
                  aria-hidden="true"
                />
              ) : null}
              <span className="sp-profile-who-name">{readout.subjectName}</span>
            </span>
          ) : null}
          <span className="sp-profile-km sp-mono">
            <strong>{readout.offRoute ? '最後 ' : ''}{readout.currentKmText ?? '—'}</strong>
            <small> / {readout.totalKmText} km</small>
          </span>
        </div>
      </section>
    );
  }

  const allGroups = snapshot?.groups ?? [];
  const selectedGroupId = selectedGroup ? (matchGroup(allGroups, selectedGroup)?.id ?? null) : null;

  return (
    <section className="sp-bottom-bar sp-bottom-groups" aria-label="集團差距">
      <span className="sp-gg-label">集團戰況</span>
      {!groupBar || groupBar.kind === 'empty' ? (
        <span className="sp-gg-empty">等待車手回報位置…</span>
      ) : groupBar.kind === 'single' ? (
        <button
          type="button"
          className="sp-gg-chip sp-gg-single"
          aria-pressed={selectedGroupId === groupBar.entry.id}
          onClick={() => onPickGroup(groupBar.entry.group)}
        >
          {groupBar.entry.leadColor ? (
            <span className="sp-gg-dot" style={{ backgroundColor: groupBar.entry.leadColor }} aria-hidden="true" />
          ) : null}
          <strong>{groupBar.message}</strong>
          <span className="sp-gg-meta sp-mono">{groupBar.entry.count} 人</span>
          {groupBar.entry.names.length > 0 ? (
            <span className="sp-gg-names">
              {groupBar.entry.names.join('、')}
              {groupBar.entry.overflowCount > 0 ? ` +${groupBar.entry.overflowCount}` : ''}
            </span>
          ) : null}
        </button>
      ) : (
        <div className="sp-gg-track">
          {groupBar.entries.map((entry) => (
            <Fragment key={entry.id}>
              {entry.gapToAheadText ? (
                <span className="sp-gg-connector sp-mono" aria-label={`差距 ${entry.gapToAheadText}`}>
                  ← {entry.gapToAheadText} →
                </span>
              ) : null}
              <button
                type="button"
                className="sp-gg-chip"
                aria-pressed={selectedGroupId === entry.id}
                onClick={() => onPickGroup(entry.group)}
              >
                {entry.leadColor ? (
                  <span className="sp-gg-dot" style={{ backgroundColor: entry.leadColor }} aria-hidden="true" />
                ) : null}
                <strong>{entry.label}</strong>
                <span className="sp-gg-meta sp-mono">{entry.count}人</span>
                {entry.names.length > 0 ? (
                  <span className="sp-gg-names">
                    {entry.names.join('、')}
                    {entry.overflowCount > 0 ? ` +${entry.overflowCount}` : ''}
                  </span>
                ) : null}
              </button>
            </Fragment>
          ))}
        </div>
      )}
    </section>
  );
});
