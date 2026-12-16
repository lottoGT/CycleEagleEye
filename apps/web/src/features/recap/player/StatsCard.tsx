/**
 * 活動回顧的結尾成績卡（可截圖分享的卡片排版）。
 *
 * - 個人版（effort !== null）：活動名稱、日期、車手名稱與色標、距離、爬升、
 *   移動時間與總時間、最佳 20／5／3／1 分鐘平均功率（估算／混合標「估」，缺值顯示「—」）。
 * - 團體版（effort === null）：活動名稱、日期、全隊人數、路線距離與爬升、車手名單。
 */
import type { CSSProperties } from 'react';
import { RECAP_BOARD_MAX_ENTRIES, type RecapMarkerBoard } from '@cgel/shared';
import type { RecapPageData } from './api.js';
import {
  formatDistanceKm,
  formatDurationHms,
  formatElevationM,
  formatMarkerDistKm,
  formatMarkerGap,
  formatPowerW,
  formatRecapDate,
  groupRouteSummary,
  isPowerEstimated,
  POWER_WINDOW_ITEMS,
  statsCardMotion,
} from './statsFormat.js';

export interface StatsCardProps {
  data: RecapPageData;
  /** 0..1，成績卡階段進度 */
  progress: number;
  reducedMotion: boolean;
}

const MAX_ROSTER_CHIPS = 10;

function MarkerBoardsSection({
  markers,
  riders,
}: {
  markers: readonly RecapMarkerBoard[] | undefined;
  riders: RecapPageData['riders'];
}) {
  if (!markers || markers.length === 0) return null;
  const riderMap = new Map(riders.map((r) => [r.id, r]));

  return (
    <section className="rc-marker-section" aria-label="站點榜">
      <div className="rc-power-header">
        <span className="rc-power-title">登山王／衝刺站點榜</span>
      </div>
      <div className="rc-marker-boards">
        {markers.map((board) => {
          const entries = board.entries.slice(0, RECAP_BOARD_MAX_ENTRIES);
          const firstReached = entries[0]?.reachedAt ?? 0;
          return (
            <div key={board.markerId} className="rc-marker-board" data-kind={board.kind}>
              <div className="rc-marker-board-head">
                <span className={`rc-marker-kind rc-marker-kind-${board.kind}`}>
                  {board.kind === 'kom' ? '登山王' : '衝刺王'}
                </span>
                <strong className="rc-marker-name">{board.name}</strong>
                <span className="rc-marker-dist">{formatMarkerDistKm(board.distM)}</span>
              </div>
              {entries.length === 0 ? (
                <p className="rc-marker-empty">尚無通過紀錄</p>
              ) : (
                <ol className="rc-marker-entries">
                  {entries.map((entry, idx) => {
                    const rider = riderMap.get(entry.riderId);
                    const name = rider?.name ?? entry.riderId;
                    const color = rider?.color ?? '#38bdf8';
                    return (
                      <li key={entry.riderId} className="rc-marker-entry">
                        <span className={`rc-marker-rank rc-marker-rank-${idx + 1}`}>{idx + 1}</span>
                        <span className="rc-group-chip-dot" style={{ background: color }} aria-hidden />
                        <span className="rc-marker-rider">{name}</span>
                        <span className="rc-marker-gap">
                          {formatMarkerGap(entry.reachedAt - firstReached, board.kind)}
                        </span>
                      </li>
                    );
                  })}
                </ol>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

export function StatsCard({ data, progress, reducedMotion }: StatsCardProps) {
  const { event, riders, effort, focusRiderId, route } = data;
  const focusRider = focusRiderId ? riders.find((r) => r.id === focusRiderId) ?? null : null;
  const accentColor = focusRider?.color ?? '#38bdf8';
  const motion = statsCardMotion(progress, reducedMotion);

  const cardStyle: CSSProperties = {
    '--rc-rider-accent': accentColor,
    opacity: motion.opacity,
    transform: `translate3d(0, ${motion.translateY.toFixed(1)}px, 0)`,
  } as CSSProperties;

  if (effort) {
    const est = isPowerEstimated(effort.powerSource);
    const powerValues = POWER_WINDOW_ITEMS.map((item) => effort.bestPowerW[item.key]);
    const maxPower = powerValues.reduce<number>((acc, v) => (v !== null && v > acc ? v : acc), 0);

    return (
      <div className="rc-stats-backdrop" role="region" aria-label="個人成績卡">
        <article className="rc-stats-card" style={cardStyle}>
          <div className="rc-stats-accent" aria-hidden />
          <div className="rc-stats-body">
            <header className="rc-stats-head">
              <div className="rc-stats-eyebrow">
                <span>RIDE RECAP · {formatRecapDate(event.startsAt)}</span>
                <span className="rc-stats-tag">個人成績</span>
              </div>
              <h2 className="rc-stats-title">{event.title}</h2>
              {focusRider ? (
                <div className="rc-stats-rider">
                  <span
                    className="rc-stats-swatch"
                    style={{ background: focusRider.color }}
                    aria-hidden
                  />
                  <span className="rc-stats-rider-name">{focusRider.name}</span>
                  {effort.finishRank !== null ? (
                    <span className="rc-stats-rank">第 {effort.finishRank} 名</span>
                  ) : null}
                </div>
              ) : null}
            </header>

            <section className="rc-stats-primary" aria-label="騎乘摘要">
              <div className="rc-stat-cell">
                <span className="rc-stat-label">距離</span>
                <span className="rc-stat-val">
                  {formatDistanceKm(effort.distanceM)}
                  {effort.distanceM !== null ? <span className="rc-stat-unit">km</span> : null}
                </span>
                {effort.avgMovingSpeedKph !== null ? (
                  <span className="rc-stat-sub">均速 {effort.avgMovingSpeedKph.toFixed(1)} km/h</span>
                ) : null}
              </div>

              <div className="rc-stat-cell">
                <span className="rc-stat-label">爬升</span>
                <span className="rc-stat-val">
                  {formatElevationM(effort.elevationGainM)}
                  {effort.elevationGainM !== null ? <span className="rc-stat-unit">m</span> : null}
                </span>
              </div>

              <div className="rc-stat-cell">
                <span className="rc-stat-label">移動時間</span>
                <span className="rc-stat-val">{formatDurationHms(effort.movingMs)}</span>
                <span className="rc-stat-sub">總時間 {formatDurationHms(effort.elapsedMs)}</span>
              </div>
            </section>

            <section className="rc-power-section" aria-label="最佳平均功率">
              <div className="rc-power-header">
                <span className="rc-power-title">最佳平均功率</span>
                {est ? <span className="rc-power-note">「估」為速度坡度估算值</span> : null}
              </div>
              <div className="rc-power-grid">
                {POWER_WINDOW_ITEMS.map((item) => {
                  const val = effort.bestPowerW[item.key];
                  const ratio = val !== null && maxPower > 0 ? Math.max(0.14, val / maxPower) : 0;
                  return (
                    <div key={item.key} className="rc-power-box">
                      <span className="rc-power-win">{item.label}</span>
                      <div className="rc-power-num">
                        <span>{formatPowerW(val)}</span>
                        {val !== null ? <span className="rc-stat-unit">W</span> : null}
                        {val !== null && est ? <span className="rc-power-est">估</span> : null}
                      </div>
                      <div className="rc-power-bar-track" aria-hidden>
                        <div
                          className="rc-power-bar-fill"
                          style={{ width: `${Math.round(ratio * 100)}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            <MarkerBoardsSection markers={data.markers} riders={riders} />

            <footer className="rc-stats-foot">
              <span>CycleEagleEye</span>
              <span>全隊 {riders.length} 人</span>
            </footer>
          </div>
        </article>
      </div>
    );
  }

  // 團體版（無個人 effort）
  const summary = groupRouteSummary(route);
  const shownRiders = riders.slice(0, MAX_ROSTER_CHIPS);
  const moreCount = Math.max(0, riders.length - shownRiders.length);

  return (
    <div className="rc-stats-backdrop" role="region" aria-label="團體回顧卡">
      <article className="rc-stats-card" style={cardStyle}>
        <div className="rc-stats-accent" aria-hidden />
        <div className="rc-stats-body">
          <header className="rc-stats-head">
            <div className="rc-stats-eyebrow">
              <span>TEAM RECAP · {formatRecapDate(event.startsAt)}</span>
              <span className="rc-stats-tag">團體回顧</span>
            </div>
            <h2 className="rc-stats-title">{event.title}</h2>
          </header>

          <section className="rc-stats-primary" aria-label="團體摘要">
            <div className="rc-stat-cell">
              <span className="rc-stat-label">全隊人數</span>
              <span className="rc-stat-val">
                {riders.length}
                <span className="rc-stat-unit">人</span>
              </span>
            </div>

            <div className="rc-stat-cell">
              <span className="rc-stat-label">路線距離</span>
              <span className="rc-stat-val">
                {formatDistanceKm(summary.distanceM)}
                {summary.distanceM !== null ? <span className="rc-stat-unit">km</span> : null}
              </span>
            </div>

            <div className="rc-stat-cell">
              <span className="rc-stat-label">路線爬升</span>
              <span className="rc-stat-val">
                {formatElevationM(summary.elevationGainM)}
                {summary.elevationGainM !== null ? <span className="rc-stat-unit">m</span> : null}
              </span>
            </div>
          </section>

          <MarkerBoardsSection markers={data.markers} riders={riders} />

          {shownRiders.length > 0 ? (
            <section className="rc-power-section" aria-label="參加車手">
              <span className="rc-power-title">參加車手</span>
              <div className="rc-group-roster">
                {shownRiders.map((r) => (
                  <span key={r.id} className="rc-group-chip">
                    <span className="rc-group-chip-dot" style={{ background: r.color }} aria-hidden />
                    {r.name}
                  </span>
                ))}
                {moreCount > 0 ? <span className="rc-group-chip">+{moreCount} 位</span> : null}
              </div>
            </section>
          ) : null}

          <footer className="rc-stats-foot">
            <span>CycleEagleEye</span>
            <span>{data.photos.length} 張活動照片</span>
          </footer>
        </div>
      </article>
    </div>
  );
}
