/**
 * 觀戰室左側懸浮轉播名次圖卡（Broadcast Chyron）：
 * - 收合時：橫式顯示前 5 名＋關注車手，直式顯示前 3 名＋關注車手；
 *   每列為「斜切名次方塊＋車手色塊＋名字＋等寬距離差距（領先 / +50 m / +1.2 km）」。
 * - 展開時：可捲動顯示全部車手、集團分段標題（點標題跟隨集團）、星號關注與即時心率／功率／估算標記。
 */
import { offRouteText } from './liveState.js';
import { memo } from 'react';
import type { RankingMode, RiderGroup } from '@cgel/shared';
import { formatCompactMetrics, ROW_TAG_LABELS, type Board, type BoardRow, type RowTag } from './board.js';
import { broadcastRowGap, selectCompactRankingRows } from './broadcast.js';
import { matchGroup } from './camera.js';
import type { BroadcastLayoutMode } from './layout.js';

export const ESTIMATED_POWER_NOTE = '估算值：沒有功率計，依速度、坡度、體重推算';

const TAG_HINTS: Record<RowTag, string> = {
  solo: '第一名附近沒有其他車手，獨自領先',
  last: '目前最後一位，補給與收尾車請留意',
};

export interface BroadcastRankingCardProps {
  board: Board;
  layout: BroadcastLayoutMode;
  expanded: boolean;
  onToggleExpanded: () => void;
  selectedRiderId: string | null;
  selectedGroup: readonly string[] | null;
  onPickRider: (riderId: string) => void;
  onPickGroup: (group: RiderGroup) => void;
  onToggleFavorite: (riderId: string) => void;
}

export const BroadcastRankingCard = memo(function BroadcastRankingCard({
  board,
  layout,
  expanded,
  onToggleExpanded,
  selectedRiderId,
  selectedGroup,
  onPickRider,
  onPickGroup,
  onToggleFavorite,
}: BroadcastRankingCardProps) {
  const limit = layout === 'portrait' ? 3 : 5;
  const compact = selectCompactRankingRows(board, { limit, selectedRiderId });

  return (
    <aside
      className="sp-rank-card"
      data-expanded={expanded ? 'true' : undefined}
      aria-label="戰況名次"
    >
      <div className="sp-rank-head">
        <span className="sp-rank-head-bar" aria-hidden="true" />
        <strong className="sp-rank-head-title">名次</strong>
        {board.rankingMode === 'free' ? <span className="sp-mode-tag">自由騎</span> : null}
        <span className="sp-rank-head-count sp-mono">
          {board.ended ? `${board.total}人` : `${board.online}/${board.total}`}
        </span>
        {expanded ? (
          <button
            type="button"
            className="sp-rank-head-btn"
            aria-expanded={expanded}
            onClick={onToggleExpanded}
          >
            收合 ▴
          </button>
        ) : null}
      </div>

      {board.total === 0 ? (
        <p className="sp-empty">還沒有車手加入</p>
      ) : !expanded ? (
        <ol className="sp-bc-list">
          {compact.items.map(({ row, gapText, pinnedAfterGap }) => {
            const selected = row.rider.id === selectedRiderId;
            const paused = row.trackingPaused && !board.ended;
            const finished = row.finished;
            const offline = Boolean(row.state && !row.online && !board.ended && !finished && !paused);
            const dimmed = paused || offline;
            const compactMetrics = formatCompactMetrics(row);
            return (
              <li
                key={row.rider.id}
                className={pinnedAfterGap ? 'sp-bc-item sp-bc-item-pinned' : 'sp-bc-item'}
              >
                <button
                  type="button"
                  className="sp-bc-row"
                  aria-pressed={selected}
                  data-leader={row.rank === 1 ? 'true' : undefined}
                  data-online={!dimmed && row.state ? 'true' : 'false'}
                  data-paused={paused ? 'true' : undefined}
                  disabled={!row.state}
                  onClick={() => onPickRider(row.rider.id)}
                  title={row.state ? `關注 ${row.rider.name}（鏡頭跟隨並切換附近 CCTV）` : `${row.rider.name} 尚未回報位置`}
                >
                  <span className="sp-bc-rank" data-rank={row.rank === 1 ? '1' : undefined}>
                    <span>{row.rank ?? '–'}</span>
                  </span>
                  <span
                    className="sp-bc-color"
                    style={{ backgroundColor: row.rider.color }}
                    aria-hidden="true"
                  />
                  <span className="sp-bc-main">
                    <span className="sp-bc-top">
                      <span className="sp-bc-name">{row.rider.name}</span>
                      {row.favorite ? (
                        <span className="sp-bc-fav" aria-label="已加星號關注">
                          ★
                        </span>
                      ) : null}
                      {finished ? (
                        <span className="sp-tag" data-tag="finished" title="這位車手已完成約騎">
                          完成
                        </span>
                      ) : null}
                      {paused ? (
                        <span className="sp-tag" data-tag="paused" title="偏離領騎人過遠，暫停追蹤並停在最後位置">
                          暫停追蹤
                        </span>
                      ) : null}
                      {row.tags.map((t) => (
                        <span key={t} className="sp-tag" data-tag={t} title={TAG_HINTS[t]}>
                          {ROW_TAG_LABELS[t]}
                        </span>
                      ))}
                      <span className="sp-bc-gap sp-mono">
                        {!row.state ? (
                          <span className="sp-bc-muted">未定位</span>
                        ) : paused ? (
                          <span className="sp-bc-off">{gapText ?? '暫停'}</span>
                        ) : finished ? (
                          gapText ?? <span className="sp-fin-tag">完成</span>
                        ) : offline ? (
                          <span className="sp-bc-off">{gapText ? `${gapText}・離` : '離線'}</span>
                        ) : (
                          gapText ?? (board.ended ? '完賽' : '—')
                        )}
                      </span>
                    </span>
                    {row.signal && <InterruptedMetrics signal={row.signal} />}
                    {offRouteText(row.state) && <span className="sp-position-note">{offRouteText(row.state)}</span>}
                    {compactMetrics.length > 0 ? (
                      <span className="sp-bc-metrics sp-mono">
                        {compactMetrics.map((m) => (
                          <span key={m.key} className="sp-bc-metric" data-metric={m.key}>
                            {m.value}
                            <small>{m.unit}</small>
                            {m.estimated ? (
                              <abbr className="sp-est" title={ESTIMATED_POWER_NOTE}>
                                估
                              </abbr>
                            ) : null}
                          </span>
                        ))}
                      </span>
                    ) : null}
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
      ) : (
        <div className="sp-rank-scroll">
          <RankingBoard
            board={board}
            selectedRiderId={selectedRiderId}
            selectedGroup={selectedGroup}
            onPickRider={onPickRider}
            onPickGroup={onPickGroup}
            onToggleFavorite={onToggleFavorite}
          />
        </div>
      )}

      {board.total > 0 ? (
        <button
          type="button"
          className="sp-rank-expand"
          aria-expanded={expanded}
          onClick={onToggleExpanded}
        >
          {expanded
            ? '▴ 收合名次'
            : compact.hiddenCount > 0
              ? `⋯ 展開全部（${compact.total} 人）`
              : '⋯ 展開詳細數據'}
        </button>
      ) : null}
    </aside>
  );
});

export function RankingBoard({
  board,
  selectedRiderId,
  selectedGroup,
  onPickRider,
  onPickGroup,
  onToggleFavorite,
}: {
  board: Board;
  selectedRiderId: string | null;
  selectedGroup: readonly string[] | null;
  onPickRider: (riderId: string) => void;
  onPickGroup: (group: RiderGroup) => void;
  onToggleFavorite: (riderId: string) => void;
}) {
  if (board.total === 0) return <p className="sp-empty">還沒有車手加入。</p>;
  const groups = board.sections.flatMap((s) => (s.group ? [s.group] : []));
  const selectedGroupId = selectedGroup ? (matchGroup(groups, selectedGroup)?.id ?? null) : null;
  const anyEstimated = board.sections.some((s) => s.rows.some((r) => r.powerEstimated));

  const rowProps = {
    ended: board.ended,
    rankingMode: board.rankingMode,
    selectedRiderId,
    onPick: onPickRider,
    onToggleFavorite,
  };
  return (
    <div className="sp-ranking">
      {board.favorites.length > 0 ? (
        <section className="sp-section sp-favorites">
          <h3 className="sp-group sp-group-static">
            <span className="sp-group-name">星號關注</span>
            <span className="sp-group-meta">{board.favorites.length} 人</span>
          </h3>
          <ol className="sp-rows">
            {board.favorites.map((row) => (
              <li key={row.rider.id}>
                <RiderRow row={row} {...rowProps} />
              </li>
            ))}
          </ol>
        </section>
      ) : null}
      {board.sections.map((section, i) => (
        <section key={section.group?.id ?? `rest-${i}`} className="sp-section">
          {section.title ? (
            section.group ? (
              <button
                type="button"
                className="sp-group"
                aria-pressed={selectedGroupId === section.group.id}
                onClick={() => onPickGroup(section.group as RiderGroup)}
              >
                <span className="sp-group-name">{section.title}</span>
                <span className="sp-group-meta">{section.rows.length} 人</span>
                {section.gapToAhead ? <span className="sp-group-gap">{section.gapToAhead}</span> : null}
              </button>
            ) : (
              <h3 className="sp-group sp-group-static">
                <span className="sp-group-name">{section.title}</span>
                <span className="sp-group-meta">{section.rows.length} 人</span>
              </h3>
            )
          ) : null}
          <ol className="sp-rows">
            {section.rows.map((row) => (
              <li key={row.rider.id}>
                <RiderRow row={row} {...rowProps} />
              </li>
            ))}
          </ol>
        </section>
      ))}
      {anyEstimated ? (
        <p className="sp-note">
          <span className="sp-est">估</span> {ESTIMATED_POWER_NOTE}
        </p>
      ) : null}
    </div>
  );
}

function InterruptedMetrics({ signal }: { signal: string }) {
  return <>
    <span className="sp-position-note">{signal}</span>
    <span className="sp-bc-metrics sp-mono">— km/h · — W · — bpm</span>
  </>;
}

function RiderRow({
  row,
  ended,
  rankingMode,
  selectedRiderId,
  onPick,
  onToggleFavorite,
}: {
  row: BoardRow;
  ended: boolean;
  rankingMode: RankingMode;
  selectedRiderId: string | null;
  onPick: (id: string) => void;
  onToggleFavorite: (id: string) => void;
}) {
  const { rider } = row;
  const selected = rider.id === selectedRiderId;
  const gapText = broadcastRowGap(row);
  const metrics: { key: string; node: React.ReactNode }[] = [];
  if (row.hrBpm !== null) metrics.push({ key: 'hr', node: <>{Math.round(row.hrBpm)} <small>bpm</small></> });
  if (row.powerW !== null)
    metrics.push({
      key: 'pw',
      node: (
        <>
          {Math.round(row.powerW)} <small>W</small>
          {row.powerEstimated ? (
            <abbr className="sp-est" title={ESTIMATED_POWER_NOTE}>
              估
            </abbr>
          ) : null}
        </>
      ),
    });
  if (row.wPerKg !== null) metrics.push({ key: 'wkg', node: <>{row.wPerKg.toFixed(1)} <small>W/kg</small></> });
  if (row.cadenceRpm !== null) metrics.push({ key: 'cad', node: <>{Math.round(row.cadenceRpm)} <small>rpm</small></> });

  const paused = row.trackingPaused && !ended;
  const finished = row.finished;
  const dimmed = paused || (!row.online && !ended && !finished);

  return (
    <div className="sp-row-wrap">
      <button
        type="button"
        className="sp-row"
        aria-pressed={selected}
        data-online={!dimmed ? 'true' : 'false'}
        data-paused={paused ? 'true' : undefined}
        disabled={!row.state}
        onClick={() => onPick(rider.id)}
        title={row.state ? `鏡頭跟隨 ${rider.name}` : undefined}
      >
        <span className="sp-bc-rank" data-rank={row.rank === 1 ? '1' : undefined}>
          <span>{row.rank ?? '–'}</span>
        </span>
        <span className="sp-bc-color" style={{ backgroundColor: rider.color }} aria-hidden="true" />
        <span className="sp-row-main">
          <span className="sp-row-line">
            <span className="sp-name">{rider.name}</span>
            {finished ? (
              <span className="sp-tag" data-tag="finished" title="這位車手已完成約騎">
                完成
              </span>
            ) : null}
            {paused ? (
              <span className="sp-tag" data-tag="paused" title="偏離領騎人過遠，暫停追蹤並停在最後位置">
                暫停追蹤
              </span>
            ) : null}
            {row.tags.map((t) => (
              <span key={t} className="sp-tag" data-tag={t} title={TAG_HINTS[t]}>
                {ROW_TAG_LABELS[t]}
              </span>
            ))}
            {gapText ? <span className="sp-gap sp-mono">{gapText}</span> : null}
          </span>
          {row.signal && <InterruptedMetrics signal={row.signal} />}
          {offRouteText(row.state) && <span className="sp-position-note">{offRouteText(row.state)}</span>}
          <span className="sp-row-line sp-row-metrics">
            {!row.state ? (
              <span className="sp-muted">尚未回報位置</span>
            ) : (
              <>
                {paused ? (
                  <span className="sp-paused-txt">暫停追蹤</span>
                ) : finished ? (
                  <span className="sp-fin-tag">完成</span>
                ) : !row.online && !ended ? (
                  <span className="sp-off">離線</span>
                ) : null}
                {ended && !finished ? <span className="sp-fin-tag">完賽</span> : null}
                {rankingMode === 'free' && row.riddenM !== null ? (
                  <span>
                    已騎 {(row.riddenM / 1000).toFixed(1)} <small>km</small>
                  </span>
                ) : null}
                {row.speedKph !== null ? (
                  <span>
                    {row.speedKph.toFixed(1)} <small>km/h</small>
                  </span>
                ) : null}
                {metrics.map((m) => (
                  <span key={m.key}>{m.node}</span>
                ))}
              </>
            )}
          </span>
        </span>
      </button>
      <button
        type="button"
        className="sp-star"
        aria-pressed={row.favorite}
        aria-label={row.favorite ? `取消星號關注 ${rider.name}` : `星號關注 ${rider.name}`}
        title={row.favorite ? '取消星號關注' : '加星號：常駐顯示在名次卡，地圖上一直顯示名字'}
        onClick={() => onToggleFavorite(rider.id)}
      >
        <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
          <path d="M10 1.8l2.5 5.2 5.7.8-4.1 4 1 5.7L10 14.8l-5.1 2.7 1-5.7-4.1-4 5.7-.8z" />
        </svg>
      </button>
    </div>
  );
}
