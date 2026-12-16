/**
 * 3D 地圖版的 2D 疊層：
 * 1. 片頭活動標題與日期；
 * 2. 上方數據列（里程、時間、時速、海拔、爬升、功率）。目前的場景契約沒有心率，所以心率欄位整個不出現，不填假值；
 *    沒有海拔的路線不顯示海拔與爬升；估算的功率標「估」；數字與單位約放大 1.3 倍（T-30-02）；
 * 3. 左上車手排行榜（最多 5 列，被跟拍對象醒目；只有 1 位車手時維持原本的小膠囊）；
 * 4. 右上小地圖（整條路線、已騎過的發光段、所有車手光點）＋其下被跟拍對象所在的行政區（RecapScene.areas）；
 * 5. 下方海拔剖面與進度（左側最高與最低刻度、游標旁目前海拔；沒有海拔時退化成單純的里程進度條）；
 * 6. 車手名牌、路上的地名標籤、地名大字、終點完成字樣；
 * 7. 過橋名牌（被跟拍對象正在過橋時，畫面下方置中，bridgePlates.ts）；
 * 8. 出框車手的方向箭頭與名字（全隊入鏡仍放不下的人，offscreenRiders.ts）。
 * 版面幾何在 shared/hudLayout.ts，鏡頭安全框與地名避讓共用。
 */
import type { RecapScene } from '@cgel/shared';
import { useMemo } from 'react';
import { AbsoluteFill, interpolate } from 'remotion';
import { formatEventDateTaiwan } from '../painted/PaintedOverlays.js';
import { FONT_SANS } from '../painted/constants.js';
import { MAP3D_FINISH_BANNER_FRAMES, MAP3D_LABEL_FADE_FRAMES } from './constants.js';
import { COMET_DIMMED_DOT_FACTOR, COMET_TAIL_LEN_M, type LocalRiderTrail } from './cometTrails.js';
import { sampleRouteElevationAtDist, type AdaptedPaintedScene, type PaintedRiderState } from '../painted/sceneAdapter.js';
import type { PaintedTimeline } from '../painted/types.js';
import { boardRiderAt, type RaceTrack } from './raceProgress.js';
import type { Map3dRiderState } from './riderStates.js';
import type { DroneCameraFrame } from '../shared/droneCamera.js';
import {
  BOARD_FOOTER_GAP_PX,
  BOARD_FOOTER_HEIGHT_PX,
  BOARD_LEFT_PX,
  BOARD_MAX_ROWS,
  BOARD_PINNED_GAP_PX,
  BOARD_ROW_HEIGHT_PX,
  BOARD_ROW_PITCH_PX,
  BOARD_TOP_PX,
  BOARD_WIDTH_PX,
  type BoardRectOptions,
  DISTRICT_STRIP_GAP_PX,
  DISTRICT_STRIP_HEIGHT_PX,
  DISTRICT_STRIP_LINE_HEIGHT,
  DISTRICT_STRIP_PAD_X_PX,
  DISTRICT_STRIP_PAD_Y_PX,
  districtStripLayout,
  HUD_SIDE_PX,
  MINI_MAP_SIZE_PX,
  MINI_MAP_TOP_PX,
  PROFILE_BOTTOM_PX,
  PROFILE_PANEL_HEIGHT_PX,
  STATS_HEIGHT_PX,
  STATS_SCALE,
  STATS_TOP_PX,
} from '../shared/hudLayout.js';
import type { DistrictDisplay } from './districts.js';
import {
  CURSOR_LABEL_FONT,
  CURSOR_LABEL_HEIGHT,
  cursorLabelBox,
  elevationAxis,
  elevationCursorLabel,
  elevationY,
  estimateEm,
  pickStatsScale,
  PLOT_BOTTOM,
  PLOT_TOP,
  PLOT_X0,
  PLOT_X1,
  PROFILE_SVG_H,
  PROFILE_SVG_W,
  PROFILE_TICK_FONT_PX,
  STATS_LABEL_BASE_PX,
  STATS_MIN_LABEL_PX,
  STATS_PANEL_PAD_PX,
  STATS_UNIT_BASE_PX,
  STATS_VALUE_BASE_PX,
} from './hud.js';
import { boardGap, boardRowCount, formatBoardGap, type PlannedBoardFrame } from './leaderboard.js';
import {
  hudRects,
  layoutRiderLabels,
  placeWorldLabel,
  powerText,
  placeRoadSign,
  ROAD_SIGN_COLOR,
  ROAD_SIGN_NAME_FONT_PX,
  ROAD_SIGN_SHIELD_FONT_PX,
  type RoadSignCandidate,
  WORLD_LABEL_COLOR,
  WORLD_LABEL_FONT_PX,
  type PlannedWorldLabel,
  type WorldLabelCandidate,
  FINISH_BANNER_RECT,
} from './labels.js';
import type { OverviewPlacePlan } from './overlayPlan.js';
import { indicatorBounds, layoutOffscreenRiders, OFFSCREEN_NAME_FONT_PX } from './offscreenRiders.js';
import { BRIDGE_PLATE_FONT_PX, BRIDGE_PLATE_ICON_PX, bridgePlateRect, truncateBridgePlateName, type BridgePlateWindow } from './bridgePlates.js';
import { OVERVIEW_PLACE_FONT_PX, overviewPlaceAlpha, placeOverviewPlace } from './overviewPlaces.js';

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** h:mm:ss（超過一小時）或 mm:ss */
export function formatClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

export interface StatCell {
  key: string;
  label: string;
  value: string;
  unit: string;
}

/** 上方數據列的欄位。沒有的數字整欄不出現（不填假值）；心率契約裡沒有，所以永遠不列 */
export function buildStatCells(opts: {
  subject: Pick<Map3dRiderState, 'distM' | 'avgSpeedKmh' | 'eleM' | 'totalGainM' | 'powerW' | 'powerEstimated'> | null;
  hasElevation: boolean;
  elapsedMs: number;
}): StatCell[] {
  const s = opts.subject;
  const cells: StatCell[] = [
    { key: 'dist', label: '里程', value: s ? (s.distM / 1000).toFixed(1) : '—', unit: 'km' },
    { key: 'time', label: '時間', value: formatClock(opts.elapsedMs), unit: '' },
    // 時速是活動時間前 3 秒的平均；視窗內沒有資料就是 —，不補 0
    { key: 'speed', label: '時速', value: s && s.avgSpeedKmh !== null ? String(Math.round(s.avgSpeedKmh)) : '—', unit: 'km/h' },
  ];
  if (opts.hasElevation) {
    cells.push({ key: 'ele', label: '海拔', value: s ? String(Math.round(s.eleM)) : '—', unit: 'm' });
    cells.push({ key: 'gain', label: '爬升', value: s ? String(Math.round(s.totalGainM)) : '—', unit: 'm' });
  }
  if (s && s.powerW !== null) {
    cells.push({ key: 'power', label: s.powerEstimated ? '功率 估' : '功率', value: String(Math.round(s.powerW)), unit: 'W' });
  }
  return cells;
}

const PANEL_BG = 'rgba(14, 16, 38, 0.72)';
const PANEL_BORDER = '1px solid rgba(255,255,255,0.14)';
const TEXT_SHADOW = '0 2px 10px rgba(0,0,0,0.65), 0 0 2px rgba(0,0,0,0.8)';

// ───────────────────────── 片頭 ─────────────────────────

function IntroTitle({ title, dateText, riderCount, frame, durationFrames }: { title: string; dateText: string; riderCount: number; frame: number; durationFrames: number }) {
  if (frame < 0 || frame >= durationFrames) return null;
  const opacity = interpolate(frame, [6, 26, durationFrames - 34, durationFrames - 8], [0, 1, 1, 0], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const rise = interpolate(frame, [6, 30], [28, 0], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
  return (
    <AbsoluteFill style={{ justifyContent: 'center', alignItems: 'center', opacity, transform: `translateY(${rise}px)` }}>
      <div style={{ textAlign: 'center', padding: '0 64px' }}>
        <div style={{ fontFamily: FONT_SANS, fontSize: 44, letterSpacing: 8, color: '#cfe9ff', textShadow: TEXT_SHADOW, fontWeight: 700 }}>{dateText}</div>
        <div style={{ fontFamily: FONT_SANS, fontSize: title.length > 20 ? 74 : title.length > 12 ? 96 : 114, fontWeight: 800, color: '#ffffff', textShadow: '0 4px 28px rgba(10,10,40,0.85), 0 0 3px rgba(0,0,0,0.9)', marginTop: 22, lineHeight: 1.15 }}>
          {title}
        </div>
        <div style={{ fontFamily: FONT_SANS, fontSize: 48, color: '#ffe9a8', textShadow: TEXT_SHADOW, marginTop: 26, fontWeight: 700 }}>
          {riderCount} 位車手 · 3D 地圖
        </div>
      </div>
    </AbsoluteFill>
  );
}

// ───────────────────────── 數據列 ─────────────────────────

/**
 * 整支影片數據列用同一個倍率（逐格換倍率會讓字忽大忽小）：取每一格的數值放得下的最小倍率。
 * 預設 STATS_SCALE（1.35）；只有最長的那幾格（例如超過一小時的時間）放不下才降，最低 STATS_MIN_SCALE。
 */
export function planStatsScale(opts: {
  fromFrame: number;
  toFrame: number;
  width: number;
  stride?: number;
  cellsAt: (frame: number) => StatCell[];
}): number {
  let scale = STATS_SCALE;
  const stride = opts.stride ?? 3;
  for (let f = opts.fromFrame; f < opts.toFrame; f += stride) scale = Math.min(scale, pickStatsScale(opts.cellsAt(f), opts.width).scale);
  return scale;
}

function StatsBar({ cells, scale, frame }: { cells: StatCell[]; scale: number; frame: number }) {
  const opacity = interpolate(frame, [20, 44], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
  const px = (base: number) => Math.round(base * scale);
  const labelPx = Math.max(STATS_MIN_LABEL_PX, px(STATS_LABEL_BASE_PX));
  const unitPx = Math.max(STATS_MIN_LABEL_PX, px(STATS_UNIT_BASE_PX));
  const valuePx = px(STATS_VALUE_BASE_PX);
  return (
    <div style={{ position: 'absolute', left: HUD_SIDE_PX, right: HUD_SIDE_PX, top: STATS_TOP_PX, height: STATS_HEIGHT_PX, opacity }}>
      <div
        style={{
          boxSizing: 'border-box',
          height: '100%',
          display: 'grid',
          gridTemplateColumns: `repeat(${Math.min(3, Math.max(1, cells.length))}, minmax(0, 1fr))`,
          alignContent: 'center',
          alignItems: 'center',
          columnGap: 16,
          rowGap: 4,
          padding: `10px ${STATS_PANEL_PAD_PX}px`,
          borderRadius: 36,
          background: PANEL_BG,
          border: PANEL_BORDER,
          boxShadow: '0 8px 30px rgba(0,0,0,0.28)',
        }}
      >
        {cells.map((c) => (
          <div key={c.key} style={{ textAlign: 'center', whiteSpace: 'nowrap', minWidth: 0 }}>
            <div style={{ fontFamily: FONT_SANS, fontSize: labelPx, color: '#a9b6e8', fontWeight: 700, letterSpacing: 1, lineHeight: 1.05 }}>
              {c.label}
              {c.unit && <span style={{ fontSize: unitPx, color: '#7f8fcf', marginLeft: 6, letterSpacing: 0 }}>{c.unit}</span>}
            </div>
            <div style={{ fontFamily: FONT_SANS, fontSize: valuePx, color: '#ffffff', fontWeight: 800, lineHeight: 0.98, fontVariantNumeric: 'tabular-nums' }}>{c.value}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ───────────────────────── 排行榜（左上） ─────────────────────────

function FinishFlag({ size }: { size: number }) {
  // 小格子旗（SVG，不依賴 emoji 字型）
  const c = size / 4;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} style={{ flex: 'none' }}>
      <rect x={size * 0.12} y={size * 0.06} width={size * 0.1} height={size * 0.9} rx={size * 0.04} fill="#e8eeff" />
      {[0, 1, 2, 3].map((row) =>
        [0, 1, 2].map((col) => (
          <rect key={`${row}-${col}`} x={size * 0.26 + col * c * 0.9} y={size * 0.1 + row * c * 0.72} width={c * 0.9} height={c * 0.72} fill={(row + col) % 2 === 0 ? '#ffffff' : '#1a1d40'} />
        )),
      )}
    </svg>
  );
}

function Leaderboard({
  plan,
  riders,
  standings,
  subjectId,
  personalRiderId,
  nowMs,
  inFinish,
  frame,
}: {
  plan: PlannedBoardFrame;
  riders: readonly PaintedRiderState[];
  standings: ReadonlyMap<string, RaceTrack>;
  subjectId: string | null;
  personalRiderId: string | null;
  nowMs: number;
  inFinish: boolean;
  frame: number;
}) {
  const opacity = interpolate(frame, [26, 50], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
  const byId = new Map(riders.map((r) => [r.id, r]));
  const stateOf = (id: string) => boardRiderAt(standings.get(id)!, nowMs, byId.get(id)?.active ?? false, inFinish);
  const leaderId = plan.order[0] ?? null;
  const leaderTrack = leaderId ? standings.get(leaderId)!.track.points : [];
  const leaderSide = leaderId ? stateOf(leaderId) : null;

  const highlightId = personalRiderId ?? subjectId;
  const rowsHeightPx = (BOARD_MAX_ROWS - 1) * BOARD_ROW_PITCH_PX + BOARD_ROW_HEIGHT_PX;
  const showFooter = plan.pagingActive;
  const footerTopPx = rowsHeightPx + BOARD_FOOTER_GAP_PX;
  const pinnedTopPx = footerTopPx + (showFooter ? BOARD_FOOTER_HEIGHT_PX + BOARD_PINNED_GAP_PX : 0);
  const containerHeightPx = plan.pinnedRow
    ? pinnedTopPx + BOARD_ROW_HEIGHT_PX
    : showFooter
      ? footerTopPx + BOARD_FOOTER_HEIGHT_PX
      : rowsHeightPx;

  const renderRow = (id: string, rank: number, topPx: number, rowOpacity: number, key: string, pinned = false) => {
    const r = byId.get(id);
    if (!r) return null;
    const isHighlight = id === highlightId || pinned;
    const state = stateOf(id);
    const myFinish = state.finishedAtMs;
    const isLeader = id === leaderId;
    let gapText: string | null = null;
    if (!isLeader && leaderSide) gapText = formatBoardGap(boardGap({ leaderTrack, leader: leaderSide, rider: state, nowMs }));
    const right = state.incomplete ? '未完成' : isLeader ? (myFinish !== null ? '完成' : '領先') : gapText;
    return (
      <div
        key={key}
        style={{
          position: 'absolute',
          left: 0,
          top: topPx,
          width: '100%',
          height: BOARD_ROW_HEIGHT_PX,
          boxSizing: 'border-box',
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          padding: '0 16px 0 12px',
          borderRadius: BOARD_ROW_HEIGHT_PX / 2,
          opacity: rowOpacity,
          background: isHighlight ? 'rgba(22,40,86,0.92)' : 'rgba(14,16,38,0.72)',
          border: isHighlight ? '2.5px solid #7df3ff' : PANEL_BORDER,
          boxShadow: isHighlight ? '0 0 20px rgba(125,243,255,0.5), 0 4px 14px rgba(0,0,0,0.35)' : '0 3px 10px rgba(0,0,0,0.25)',
        }}
      >
        <div style={{ width: 44, textAlign: 'center', fontFamily: FONT_SANS, fontSize: 32, fontWeight: 900, color: rank === 1 ? '#ffe9a8' : '#dfe6ff', fontVariantNumeric: 'tabular-nums', textShadow: TEXT_SHADOW }}>{rank}</div>
        <div style={{ flex: 'none', width: 20, height: 20, borderRadius: 10, background: r.color, border: '2.5px solid #ffffff', boxShadow: '0 0 5px rgba(0,0,0,0.6)' }} />
        <div style={{ flex: 1, minWidth: 0, fontFamily: FONT_SANS, fontSize: isHighlight ? 35 : 33, fontWeight: 800, color: '#ffffff', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', textShadow: TEXT_SHADOW }}>{r.name}</div>
        {myFinish !== null && <FinishFlag size={26} />}
        {right && (
          <div style={{ flex: 'none', fontFamily: FONT_SANS, fontSize: 30, fontWeight: 800, color: isLeader ? '#ffe9a8' : '#cfe9ff', fontVariantNumeric: 'tabular-nums', textShadow: TEXT_SHADOW }}>{right}</div>
        )}
      </div>
    );
  };

  return (
    <div style={{ position: 'absolute', left: BOARD_LEFT_PX, top: BOARD_TOP_PX, width: BOARD_WIDTH_PX, height: containerHeightPx, opacity }}>
      <div style={{ position: 'absolute', left: 0, top: 0, width: '100%', height: rowsHeightPx, opacity: plan.pageOpacity }}>
        {plan.rows.map((row) => renderRow(row.id, row.rank, row.slot * BOARD_ROW_PITCH_PX, row.opacity, row.id))}
      </div>
      {showFooter && (
        <div
          style={{
            position: 'absolute',
            left: 0,
            top: footerTopPx,
            width: '100%',
            height: BOARD_FOOTER_HEIGHT_PX,
            display: 'flex',
            alignItems: 'center',
            justifyContent: plan.truncated ? 'space-between' : 'flex-end',
            padding: '0 8px',
            boxSizing: 'border-box',
          }}
        >
          {plan.truncated && (
            <div
              style={{
                fontFamily: FONT_SANS,
                fontSize: 22,
                fontWeight: 800,
                color: '#cfe9ff',
                background: 'rgba(14,16,38,0.78)',
                border: PANEL_BORDER,
                borderRadius: 999,
                padding: '2px 14px',
                lineHeight: 1.2,
                textShadow: TEXT_SHADOW,
              }}
            >
              前 30 名 · 共 {plan.totalCount} 人
            </div>
          )}
          {plan.pageCount > 1 && (
            <div
              style={{
                fontFamily: FONT_SANS,
                fontSize: 23,
                fontWeight: 900,
                color: '#ffe9a8',
                background: 'rgba(14,16,38,0.82)',
                border: PANEL_BORDER,
                borderRadius: 999,
                padding: '2px 14px',
                lineHeight: 1.2,
                fontVariantNumeric: 'tabular-nums',
                textShadow: TEXT_SHADOW,
              }}
            >
              {plan.pageNumber}/{plan.pageCount}
            </div>
          )}
        </div>
      )}
      {plan.pinnedRow && renderRow(plan.pinnedRow.id, plan.pinnedRow.rank, pinnedTopPx, 1, `pinned-${plan.pinnedRow.id}`, true)}
    </div>
  );
}

/** 只有 1 位車手時左上維持原本的小膠囊（單列排行榜沒有資訊量） */
function WhoCapsule({ who, frame }: { who: string; frame: number }) {
  const opacity = interpolate(frame, [20, 44], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
  return (
    <div style={{ position: 'absolute', left: BOARD_LEFT_PX, top: BOARD_TOP_PX, maxWidth: BOARD_WIDTH_PX, boxSizing: 'border-box', opacity, fontFamily: FONT_SANS, fontSize: 46, color: '#e7f7ff', fontWeight: 700, background: 'rgba(14,16,38,0.6)', border: PANEL_BORDER, borderRadius: 999, padding: '10px 26px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', textShadow: '0 1px 4px rgba(0,0,0,0.6)' }}>
      {who}
    </div>
  );
}

// ───────────────────────── 小地圖 ─────────────────────────

const MINI = MINI_MAP_SIZE_PX;
/** 相對 T-30-01（250 px）的放大倍率，線寬與點的大小跟著放大 */
const MINI_K = MINI / 250;

function MiniMap({
  adapted,
  riders,
  subjectId,
  headDistM,
  district,
  frame,
  localTrails,
  focusRiderId,
  retainedTrailRiderId,
}: {
  adapted: AdaptedPaintedScene;
  riders: readonly PaintedRiderState[];
  subjectId: string | null;
  headDistM: number | null;
  district: DistrictDisplay | null;
  frame: number;
  localTrails?: readonly LocalRiderTrail[];
  focusRiderId?: string | null;
  retainedTrailRiderId?: string | null;
}) {
  const isFreeRide = Boolean(localTrails && localTrails.length > 0);
  const fit = useMemo(() => {
    const pts: Array<{ x: number; z: number; totalDistM?: number }> = [];
    if (isFreeRide && localTrails) {
      const shown = focusRiderId ? localTrails.filter((t) => t.riderId === focusRiderId) : localTrails;
      const source = shown.length > 0 ? shown : localTrails;
      for (const t of source) {
        for (const seg of t.segments) {
          for (const p of seg) pts.push({ x: p.x, z: p.z });
        }
      }
    }
    const routePts = adapted.route;
    const bboxPts = pts.length >= 2 ? pts : routePts;
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const p of bboxPts) {
      minX = Math.min(minX, p.x);
      maxX = Math.max(maxX, p.x);
      minZ = Math.min(minZ, p.z);
      maxZ = Math.max(maxZ, p.z);
    }
    const pad = 26 * MINI_K;
    const span = Math.max(maxX - minX, maxZ - minZ, 1);
    const scale = (MINI - pad * 2) / span;
    const ox = (MINI - (maxX - minX) * scale) / 2 - minX * scale;
    const oz = (MINI - (maxZ - minZ) * scale) / 2 - minZ * scale;
    const stride = Math.max(1, Math.floor(routePts.length / 220));
    const sampled = routePts.filter((_, i) => i % stride === 0 || i === routePts.length - 1);
    const sampledTrails = isFreeRide && localTrails
      ? localTrails.map((t) => {
          const totalPts = t.segments.reduce((s, seg) => s + seg.length, 0);
          const step = Math.max(1, Math.floor(totalPts / 180));
          return {
            riderId: t.riderId,
            color: t.color,
            segments: t.segments.map((seg) => seg.filter((_, i) => i % step === 0 || i === seg.length - 1)),
          };
        })
      : [];
    return { scale, ox, oz, sampled, sampledTrails };
  }, [adapted.route, isFreeRide, localTrails, focusRiderId]);
  const X = (x: number) => x * fit.scale + fit.ox;
  const Z = (z: number) => z * fit.scale + fit.oz;
  const path = (list: ReadonlyArray<{ x: number; z: number }>) => list.map((p, i) => `${i === 0 ? 'M' : 'L'}${X(p.x).toFixed(1)} ${Z(p.z).toFixed(1)}`).join(' ');
  const riderDistById = useMemo(() => new Map(riders.map((r) => [r.id, r])), [riders]);
  const retainedId = retainedTrailRiderId ?? focusRiderId ?? subjectId;
  const retainedRider = retainedId ? riderDistById.get(retainedId) ?? null : null;
  const retainedDistM = retainedRider && retainedRider.active ? retainedRider.distM : headDistM;
  const retainedDone = retainedDistM === null ? [] : fit.sampled.filter((p) => p.totalDistM <= retainedDistM);
  const retainedColor = retainedRider?.color ?? '#7df3ff';
  // 保留軌跡排在最後畫（蓋在其他車友上面，不會被蓋住）
  const orderedSampledTrails = useMemo(() => {
    if (fit.sampledTrails.length <= 1) return fit.sampledTrails;
    return [...fit.sampledTrails].sort((a, b) => Number(a.riderId === retainedId) - Number(b.riderId === retainedId));
  }, [fit.sampledTrails, retainedId]);
  const opacity = interpolate(frame, [26, 50], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
  const topDotId = focusRiderId ?? retainedId ?? subjectId;
  return (
    <>
      <div style={{ position: 'absolute', right: HUD_SIDE_PX, top: MINI_MAP_TOP_PX, width: MINI, height: MINI, opacity }}>
        <svg width={MINI} height={MINI} viewBox={`0 0 ${MINI} ${MINI}`}>
          <defs>
            <clipPath id="map3d-mini-clip">
              <rect x="0" y="0" width={MINI} height={MINI} rx={34 * MINI_K} />
            </clipPath>
          </defs>
          <rect x="0" y="0" width={MINI} height={MINI} rx={34 * MINI_K} fill="rgba(14,16,38,0.8)" stroke="rgba(255,255,255,0.18)" />
          <g clipPath="url(#map3d-mini-clip)">
            {isFreeRide ? (
              orderedSampledTrails.map((tr) => {
                const st = riderDistById.get(tr.riderId);
                if (!st || !st.active) return null;
                const isRetained = tr.riderId === retainedId;
                const isDim = Boolean(focusRiderId && tr.riderId !== focusRiderId);
                const tailMinDist = Math.max(0, st.distM - COMET_TAIL_LEN_M);
                return tr.segments.map((seg, si) => {
                  // 只有保留軌跡車手留下完整已騎路徑；其他車友只畫短彗星拖尾
                  const traveled = isRetained
                    ? seg.filter((p) => p.distM <= st.distM)
                    : seg.filter((p) => p.distM >= tailMinDist && p.distM <= st.distM);
                  if (traveled.length < 2) return null;
                  return (
                    <path
                      key={`${tr.riderId}-${si}`}
                      d={path(traveled)}
                      fill="none"
                      stroke={tr.color}
                      strokeOpacity={isRetained ? 0.96 : isDim ? 0.28 : 0.65}
                      strokeWidth={(isRetained ? 6 : isDim ? 3 : 4) * MINI_K}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  );
                });
              })
            ) : (
              <>
                <path d={path(fit.sampled)} fill="none" stroke="rgba(190,200,255,0.55)" strokeWidth={5 * MINI_K} strokeLinecap="round" strokeLinejoin="round" />
                {riders
                  .filter((r) => r.active && r.id !== retainedId)
                  .map((r) => {
                    const tailMin = Math.max(0, r.distM - COMET_TAIL_LEN_M);
                    const tailPts = fit.sampled.filter((p) => p.totalDistM >= tailMin && p.totalDistM <= r.distM);
                    if (tailPts.length < 2) return null;
                    const isDim = Boolean(focusRiderId && r.id !== focusRiderId);
                    return (
                      <path
                        key={`mini-comet-${r.id}`}
                        d={path(tailPts)}
                        fill="none"
                        stroke={r.color}
                        strokeOpacity={isDim ? 0.28 : 0.65}
                        strokeWidth={(isDim ? 3 : 4) * MINI_K}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    );
                  })}
                {retainedDone.length > 1 && (
                  <path
                    d={path(retainedDone)}
                    fill="none"
                    stroke={retainedColor}
                    strokeOpacity={0.96}
                    strokeWidth={6.2 * MINI_K}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                )}
              </>
            )}
            {riders
              .filter((r) => r.active && r.id !== topDotId)
              .map((r) => (
                <circle
                  key={r.id}
                  cx={X(r.worldX)}
                  cy={Z(r.worldZ)}
                  r={5.5 * MINI_K}
                  fill={r.color}
                  stroke="#fff"
                  strokeWidth={1.6 * MINI_K}
                  opacity={r.opacity * (focusRiderId && r.id !== focusRiderId ? COMET_DIMMED_DOT_FACTOR : 1)}
                />
              ))}
            {riders
              .filter((r) => r.active && r.id === topDotId)
              .map((r) => (
                <g key={r.id}>
                  <circle cx={X(r.worldX)} cy={Z(r.worldZ)} r={13 * MINI_K} fill="rgba(125,243,255,0.28)" />
                  <circle cx={X(r.worldX)} cy={Z(r.worldZ)} r={7.5 * MINI_K} fill={r.color} stroke="#fff" strokeWidth={2.4 * MINI_K} />
                </g>
              ))}
          </g>
        </svg>
      </div>
      {district && (() => {
        const strip = districtStripLayout(district.text, MINI);
        const textOpacity = district.boxOpacity > 0 ? district.textOpacity / district.boxOpacity : 0;
        return (
          <div
            style={{
              position: 'absolute',
              right: HUD_SIDE_PX,
              top: MINI_MAP_TOP_PX + MINI + DISTRICT_STRIP_GAP_PX,
              width: MINI,
              height: strip.heightPx,
              boxSizing: 'border-box',
              padding: strip.lines.length <= 1 ? `0 ${DISTRICT_STRIP_PAD_X_PX}px` : `${DISTRICT_STRIP_PAD_Y_PX}px ${DISTRICT_STRIP_PAD_X_PX}px`,
              borderRadius: Math.min(DISTRICT_STRIP_HEIGHT_PX / 2, strip.heightPx / 2),
              background: 'rgba(14,16,38,0.8)',
              border: PANEL_BORDER,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              opacity: opacity * district.boxOpacity,
            }}
          >
            {strip.lines.map((line, i) => (
              <span
                key={i}
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: strip.fontPx,
                  fontWeight: 800,
                  lineHeight: DISTRICT_STRIP_LINE_HEIGHT,
                  color: '#ffffff',
                  letterSpacing: 0,
                  textAlign: 'center',
                  maxWidth: '100%',
                  overflowWrap: 'anywhere',
                  opacity: textOpacity,
                  textShadow: TEXT_SHADOW,
                }}
              >
                {line}
              </span>
            ))}
          </div>
        );
      })()}
    </>
  );
}

// ───────────────────────── 海拔剖面 ─────────────────────────
// SVG 幾何常數（PROFILE_SVG_W/H、PLOT_*、CURSOR_LABEL_*）在 ./hud.js，測試與繪圖共用同一份

function ElevationProfile({
  adapted,
  headDistM,
  eleM,
  frame,
}: {
  adapted: AdaptedPaintedScene;
  headDistM: number | null;
  /** 被跟拍對象目前海拔（與數據列同一個來源） */
  eleM: number | null;
  frame: number;
}) {
  const total = Math.max(1, adapted.totalRouteDistM);
  const progress = clamp((headDistM ?? 0) / total, 0, 1);
  const opacity = interpolate(frame, [30, 56], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
  const axis = useMemo(
    () => (adapted.hasElevation && adapted.elevationProfile.length >= 2 ? elevationAxis(adapted.minElevationM, adapted.maxElevationM) : null),
    [adapted],
  );
  const shape = useMemo(() => {
    if (!axis) return null;
    const n = 160;
    const pts: Array<[number, number]> = [];
    for (let i = 0; i <= n; i++) {
      const d = (i / n) * total;
      const e = sampleRouteElevationAtDist(adapted, d) ?? axis.lo;
      pts.push([PLOT_X0 + (i / n) * (PLOT_X1 - PLOT_X0), elevationY(e, axis, PLOT_TOP, PLOT_BOTTOM)]);
    }
    const line = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(' ');
    const area = `${line} L${PLOT_X1} ${PROFILE_SVG_H - 6} L${PLOT_X0} ${PROFILE_SVG_H - 6} Z`;
    return { line, area, pts };
  }, [adapted, axis, total]);

  const headX = PLOT_X0 + progress * (PLOT_X1 - PLOT_X0);
  const headY = shape ? shape.pts[Math.min(shape.pts.length - 1, Math.round(progress * (shape.pts.length - 1)))]![1] : (PLOT_TOP + PLOT_BOTTOM) / 2;
  const cursorText = elevationCursorLabel(eleM, shape !== null);
  const labelW = cursorText ? estimateEm(cursorText) * CURSOR_LABEL_FONT + 36 : 0;
  const labelBox = cursorText ? cursorLabelBox({ cursorX: headX, labelW, labelH: CURSOR_LABEL_HEIGHT, plot: { x0: PLOT_X0, x1: PLOT_X1 } }) : null;
  return (
    <div style={{ position: 'absolute', left: HUD_SIDE_PX, right: HUD_SIDE_PX, bottom: PROFILE_BOTTOM_PX, height: PROFILE_PANEL_HEIGHT_PX, opacity }}>
      <div style={{ boxSizing: 'border-box', height: '100%', padding: '12px 18px 8px', borderRadius: 32, background: PANEL_BG, border: PANEL_BORDER, boxShadow: '0 8px 30px rgba(0,0,0,0.28)' }}>
        <svg width={PROFILE_SVG_W} height={PROFILE_SVG_H} viewBox={`0 0 ${PROFILE_SVG_W} ${PROFILE_SVG_H}`} style={{ display: 'block', overflow: 'visible' }}>
          <defs>
            <clipPath id="map3d-prof-done">
              <rect x="0" y="0" width={headX} height={PROFILE_SVG_H} />
            </clipPath>
            <linearGradient id="map3d-prof-fill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="#7df3ff" stopOpacity="0.85" />
              <stop offset="1" stopColor="#6a5cff" stopOpacity="0.25" />
            </linearGradient>
          </defs>
          {shape && axis ? (
            <>
              {axis.ticks.map((t) => {
                const y = elevationY(t.value, axis, PLOT_TOP, PLOT_BOTTOM);
                return (
                  <g key={t.kind}>
                    <line x1={PLOT_X0 - 6} x2={PLOT_X1} y1={y} y2={y} stroke="rgba(190,200,255,0.34)" strokeWidth="2" strokeDasharray="3 7" />
                    <text x={PLOT_X0 - 16} y={y + 13} textAnchor="end" fontFamily={FONT_SANS} fontSize={PROFILE_TICK_FONT_PX} fontWeight="700" fill={t.kind === 'max' ? '#ffe9a8' : '#b9c4ef'}>
                      {t.label}
                    </text>
                  </g>
                );
              })}
              <path d={shape.area} fill="rgba(190,200,255,0.16)" />
              <path d={shape.line} fill="none" stroke="rgba(190,200,255,0.5)" strokeWidth="3" />
              <g clipPath="url(#map3d-prof-done)">
                <path d={shape.area} fill="url(#map3d-prof-fill)" />
                <path d={shape.line} fill="none" stroke="#9ff7ff" strokeWidth="4" />
              </g>
            </>
          ) : (
            <>
              <rect x={PLOT_X0} y={(PLOT_TOP + PLOT_BOTTOM) / 2 - 8} width={PLOT_X1 - PLOT_X0} height="16" rx="8" fill="rgba(190,200,255,0.22)" />
              <rect x={PLOT_X0} y={(PLOT_TOP + PLOT_BOTTOM) / 2 - 8} width={headX - PLOT_X0} height="16" rx="8" fill="#7df3ff" />
            </>
          )}
          <line x1={headX} x2={headX} y1={cursorText && labelBox ? headY : PLOT_TOP - 8} y2={PROFILE_SVG_H - 6} stroke="rgba(255,255,255,0.5)" strokeWidth="2" strokeDasharray="4 5" />
          {cursorText && labelBox && (
            <line x1={labelBox.stemX} y1={labelBox.y1} x2={headX} y2={headY} stroke="#7df3ff" strokeWidth="2.5" strokeOpacity="0.88" />
          )}
          <circle cx={headX} cy={headY} r="11" fill="#ffffff" stroke="#38e8ff" strokeWidth="5" />
          {cursorText && labelBox && (
            <g>
              <rect x={labelBox.x0} y={labelBox.y0} width={labelBox.x1 - labelBox.x0} height={labelBox.y1 - labelBox.y0} rx={CURSOR_LABEL_HEIGHT / 2} fill="rgba(10,12,34,0.92)" stroke="#7df3ff" strokeWidth="3" />
              <text x={(labelBox.x0 + labelBox.x1) / 2} y={labelBox.y0 + 46} textAnchor="middle" fontFamily={FONT_SANS} fontSize={CURSOR_LABEL_FONT} fontWeight="800" fill="#ffffff" style={{ fontVariantNumeric: 'tabular-nums' }}>
                {cursorText}
              </text>
            </g>
          )}
        </svg>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', fontFamily: FONT_SANS, fontSize: 42, color: '#b9c4ef', fontWeight: 700, marginTop: 4, padding: `0 6px 0 ${PLOT_X0 - 18}px` }}>
          <span style={{ color: '#ffffff', fontSize: 44 }}>{Math.round(progress * 100)}%</span>
          <span>
            {((headDistM ?? 0) / 1000).toFixed(1)} / {(total / 1000).toFixed(1)} km
          </span>
        </div>
      </div>
    </div>
  );
}

// ───────────────────────── 名牌與地名 ─────────────────────────

const NAME_STROKE = '0 0 4px rgba(10,12,40,0.95), 0 2px 8px rgba(10,12,40,0.9), 0 0 2px #000';

function WorldLabels({
  cam,
  riders,
  subjectId,
  candidates,
  planned,
  heightAt,
  width,
  height,
  boardRows,
  boardOpts,
  districtHeightPx,
  fade,
}: {
  fade: number;
  cam: DroneCameraFrame;
  riders: readonly PaintedRiderState[];
  subjectId: string | null;
  candidates: readonly WorldLabelCandidate[];
  planned: readonly PlannedWorldLabel[];
  heightAt: (x: number, z: number) => number;
  width: number;
  height: number;
  boardRows: number;
  boardOpts?: BoardRectOptions;
  districtHeightPx: number;
}) {
  // 出框箭頭（OffscreenArrows 用同一個函式排，結果相同）先占位，車手名牌避開它
  const arrowBounds = layoutOffscreenRiders(riders, cam, subjectId, width, height).map(indicatorBounds);
  const riderLabels = layoutRiderLabels(riders, cam, subjectId, { width, height, obstacles: [...hudRects(width, height, boardRows, districtHeightPx, boardOpts), ...arrowBounds] });
  const byId = new Map(riders.map((r) => [r.id, r]));
  return (
    <AbsoluteFill style={{ pointerEvents: 'none', opacity: fade }}>
      {planned.map((pl) => {
        const c = candidates[pl.index]!;
        const place = placeWorldLabel(c, heightAt(c.x, c.z), cam, width, height);
        if (!place) return null;
        const color = WORLD_LABEL_COLOR[c.kind];
        const boxW = place.box.x1 - place.box.x0;
        return (
          <div key={c.key} style={{ position: 'absolute', left: 0, top: 0, width, height, opacity: pl.alpha }}>
            {place.pinned ? (
              <PinArrow box={place.box} dir={place.pinned} color={color} size={26} />
            ) : (
              <>
                <div style={{ position: 'absolute', left: place.anchorX - 1.5, top: place.box.y1, width: 3, height: place.anchorY - place.box.y1, background: color, boxShadow: '0 0 6px rgba(0,0,0,0.7)' }} />
                <div style={{ position: 'absolute', left: place.anchorX - 11, top: place.anchorY - 11, width: 22, height: 22, borderRadius: 11, background: color, border: '3px solid #fff', boxShadow: '0 0 8px rgba(0,0,0,0.75)' }} />
              </>
            )}
            <div
              style={{
                position: 'absolute',
                left: place.box.x0,
                top: place.box.y0,
                width: boxW,
                height: place.box.y1 - place.box.y0,
                borderRadius: 20,
                background: 'rgba(14,16,38,0.62)',
                border: `3px solid ${color}`,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontFamily: FONT_SANS,
                fontSize: WORLD_LABEL_FONT_PX,
                fontWeight: 800,
                color: '#ffffff',
                letterSpacing: 1,
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textShadow: NAME_STROKE,
              }}
            >
              {place.displayName ?? c.name}
            </div>
          </div>
        );
      })}
      {riderLabels.map((l) => {
        const r = byId.get(l.id)!;
        const power = l.showPower ? powerText(r) : null;
        return (
          <div key={`r-${l.id}`} style={{ position: 'absolute', left: l.x, top: l.y, transform: 'translate(-50%, -100%)', opacity: l.opacity, textAlign: 'center' }}>
            <div
              style={{
                display: 'inline-block',
                fontFamily: FONT_SANS,
                fontSize: l.nameFontPx,
                fontWeight: 900,
                lineHeight: 1.15,
                color: '#ffffff',
                background: l.isSubject ? 'rgba(20,28,60,0.88)' : 'rgba(14,16,38,0.78)',
                border: `4px solid ${r.color}`,
                borderRadius: 999,
                padding: l.isSubject ? '5px 26px' : '4px 22px',
                boxShadow: l.isSubject ? '0 0 26px rgba(125,243,255,0.8)' : '0 2px 10px rgba(0,0,0,0.5)',
                whiteSpace: 'nowrap',
                textShadow: NAME_STROKE,
              }}
            >
              {l.displayName}
            </div>
            {power && (
              <div style={{ fontFamily: FONT_SANS, fontSize: l.powerFontPx, fontWeight: 900, lineHeight: 1.1, color: '#ffe9a8', marginTop: 6, textShadow: `${NAME_STROKE}, 0 0 10px rgba(0,0,0,0.9)`, WebkitTextStroke: '1.5px rgba(10,12,40,0.9)' }}>{power}</div>
            )}
          </div>
        );
      })}
    </AbsoluteFill>
  );
}

/** 路名牌（道路編號小牌子＋路名）：錨在 3D 路線上，近大遠小，跟著鏡頭透視移動 */
/** 釘在邊緣的名字方塊：用三角形指向真正的位置（上＝前方、左右＝偏在那一側），不畫細線與圓點 */
function PinArrow({ box, dir, color, size }: { box: { x0: number; x1: number; y0: number; y1: number }; dir: 'up' | 'left' | 'right'; color: string; size: number }) {
  const half = size / 2;
  const base: React.CSSProperties = { position: 'absolute', width: 0, height: 0, filter: 'drop-shadow(0 0 5px rgba(0,0,0,0.75))' };
  const cx = (box.x0 + box.x1) / 2;
  const cy = (box.y0 + box.y1) / 2;
  if (dir === 'up') return <div style={{ ...base, left: cx - half, top: box.y0 - size - 4, borderLeft: `${half}px solid transparent`, borderRight: `${half}px solid transparent`, borderBottom: `${size}px solid ${color}` }} />;
  if (dir === 'left') return <div style={{ ...base, left: box.x0 - size - 4, top: cy - half, borderTop: `${half}px solid transparent`, borderBottom: `${half}px solid transparent`, borderRight: `${size}px solid ${color}` }} />;
  return <div style={{ ...base, left: box.x1 + 4, top: cy - half, borderTop: `${half}px solid transparent`, borderBottom: `${half}px solid transparent`, borderLeft: `${size}px solid ${color}` }} />;
}

function RoadSigns({
  cam,
  signs,
  planned,
  heightAt,
  width,
  height,
  fade,
}: {
  cam: DroneCameraFrame;
  signs: readonly RoadSignCandidate[];
  planned: readonly PlannedWorldLabel[];
  heightAt: (x: number, z: number) => number;
  width: number;
  height: number;
  fade: number;
}) {
  return (
    <AbsoluteFill style={{ pointerEvents: 'none', opacity: fade }}>
      {planned.map((pl) => {
        const c = signs[pl.index]!;
        const place = placeRoadSign(c, heightAt(c.x, c.z), cam, width, height);
        if (!place) return null;
        const color = ROAD_SIGN_COLOR[c.roadClass];
        const s = place.scale;
        const boxW = place.box.x1 - place.box.x0;
        const boxH = place.box.y1 - place.box.y0;
        return (
          <div key={c.key} style={{ position: 'absolute', left: 0, top: 0, width, height, opacity: pl.alpha }}>
            {place.pinned ? (
              <PinArrow box={place.box} dir={place.pinned} color={color} size={24 * s} />
            ) : (
              <>
                <div style={{ position: 'absolute', left: place.anchorX - 2, top: place.box.y1, width: 4, height: Math.max(0, place.anchorY - place.box.y1), background: color, boxShadow: '0 0 6px rgba(0,0,0,0.7)' }} />
                <div style={{ position: 'absolute', left: place.anchorX - 8 * s, top: place.anchorY - 8 * s, width: 16 * s, height: 16 * s, borderRadius: 16 * s, background: color, border: `${3 * s}px solid #fff`, boxShadow: '0 0 8px rgba(0,0,0,0.75)' }} />
              </>
            )}
            <div
              style={{
                position: 'absolute',
                left: place.box.x0,
                top: place.box.y0,
                width: boxW,
                height: boxH,
                borderRadius: 14 * s,
                background: 'rgba(14,16,38,0.78)',
                border: `${3 * s}px solid ${color}`,
                display: 'flex',
                alignItems: 'stretch',
                overflow: 'hidden',
                boxShadow: '0 3px 12px rgba(0,0,0,0.5)',
                fontFamily: FONT_SANS,
                whiteSpace: 'nowrap',
              }}
            >
              {c.shield && (
                <div style={{ width: place.shieldW, background: color, color: '#fff', fontSize: ROAD_SIGN_SHIELD_FONT_PX * s, fontWeight: 900, display: 'flex', alignItems: 'center', justifyContent: 'center', letterSpacing: 1, textShadow: '0 1px 4px rgba(0,0,0,0.5)' }}>{c.shield}</div>
              )}
              {(place.displayRoadName ?? c.name) && (
                <div style={{ flex: 1, color: '#fff', fontSize: (c.shield ? ROAD_SIGN_NAME_FONT_PX : ROAD_SIGN_NAME_FONT_PX + 4) * s, fontWeight: 800, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: `0 ${6 * s}px`, textShadow: NAME_STROKE }}>{place.displayRoadName ?? c.name}</div>
              )}
            </div>
          </div>
        );
      })}
    </AbsoluteFill>
  );
}

/** 終點拉遠看全程時底圖上的縣市鄉鎮名：大字、白字深色描邊（日夜都讀得到），地面點有小圓點 */
function OverviewPlaces({ plan, cam, heightAt, width, height, frame }: { plan: OverviewPlacePlan; cam: DroneCameraFrame; heightAt: (x: number, z: number) => number; width: number; height: number; frame: number }) {
  const alpha = overviewPlaceAlpha(frame, plan.startFrame, plan.endFrame);
  if (alpha <= 0) return null;
  return (
    <AbsoluteFill style={{ pointerEvents: 'none', opacity: alpha }}>
      {plan.chosen.map(({ index, side }) => {
        const c = plan.candidates[index]!;
        const pl = placeOverviewPlace(c, heightAt(c.x, c.z), cam, width, height, side);
        if (!pl) return null;
        const font = OVERVIEW_PLACE_FONT_PX[c.kind];
        return (
          <div key={c.key}>
            <div style={{ position: 'absolute', left: pl.anchorX - 8, top: pl.anchorY - 8, width: 16, height: 16, borderRadius: 8, background: '#fff', border: '3px solid #1b2150', boxShadow: '0 0 8px rgba(0,0,0,0.6)' }} />
            <div
              style={{
                position: 'absolute',
                left: pl.box.x0,
                top: pl.box.y0,
                width: pl.box.x1 - pl.box.x0,
                height: pl.box.y1 - pl.box.y0,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontFamily: FONT_SANS,
                fontSize: font,
                fontWeight: 900,
                letterSpacing: 2,
                color: '#ffffff',
                whiteSpace: 'nowrap',
                textShadow: '0 0 6px rgba(10,12,40,1), 0 0 3px rgba(10,12,40,1), 0 2px 10px rgba(10,12,40,0.95), 0 0 2px #000',
              }}
            >
              {c.name}
            </div>
          </div>
        );
      })}
    </AbsoluteFill>
  );
}

function PlaceTitleCaption({ timeline, frame }: { timeline: PaintedTimeline; frame: number }) {
  const t = timeline.placeTitles.find((p) => frame >= p.startFrame && frame < p.endFrame);
  if (!t) return null;
  const dur = Math.max(2, t.endFrame - t.startFrame);
  const opacity = interpolate(frame, [t.startFrame, t.startFrame + 10, t.endFrame - 12, t.endFrame], [0, 1, 1, 0], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
  const rise = interpolate(frame, [t.startFrame, t.startFrame + 14], [18, 0], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
  void dur;
  const sub = t.kind === 'peak' && t.eleM != null ? `海拔 ${Math.round(t.eleM)} m` : t.kind === 'township' ? '行政區' : null;
  const titleFont = t.name.length > 8 ? 84 : t.name.length > 6 ? 96 : 112;
  return (
    <div style={{ position: 'absolute', left: 0, right: 0, bottom: 358, padding: '0 40px', textAlign: 'center', opacity, transform: `translateY(${rise}px)` }}>
      <div style={{ fontFamily: FONT_SANS, fontSize: titleFont, fontWeight: 900, color: '#ffffff', letterSpacing: t.name.length > 6 ? 4 : 8, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', textShadow: '0 4px 24px rgba(10,10,50,0.9), 0 0 3px #000' }}>{t.name}</div>
      {sub && <div style={{ fontFamily: FONT_SANS, fontSize: 44, color: '#cfe9ff', fontWeight: 700, textShadow: TEXT_SHADOW, marginTop: 6 }}>{sub}</div>}
    </div>
  );
}

/** 出框車手的方向箭頭與名字（T-20261202-02 C：全隊入鏡拉到上限仍放不下的人） */
function OffscreenArrows({ cam, riders, subjectId, width, height, fade }: { cam: DroneCameraFrame; riders: readonly PaintedRiderState[]; subjectId: string | null; width: number; height: number; fade: number }) {
  if (fade <= 0.01) return null;
  const items = layoutOffscreenRiders(riders, cam, subjectId, width, height);
  return (
    <>
      {items.map((it) => (
        <div key={it.id} style={{ position: 'absolute', left: 0, top: 0, opacity: fade }}>
          <svg style={{ position: 'absolute', left: it.x - 29, top: it.y - 29 }} width={58} height={58} viewBox="-29 -29 58 58" aria-hidden>
            <g transform={`rotate(${(it.angle * 180) / Math.PI})`}>
              <path d="M25 0 L-12 -19 L-5 0 L-12 19 Z" fill={it.color} stroke="#ffffff" strokeWidth={3} strokeLinejoin="round" />
            </g>
          </svg>
          <div
            style={{
              position: 'absolute',
              left: it.box.x0,
              top: it.box.y0,
              width: it.box.x1 - it.box.x0,
              height: it.box.y1 - it.box.y0,
              boxSizing: 'border-box',
              borderRadius: (it.box.y1 - it.box.y0) / 2,
              background: 'rgba(14,16,38,0.78)',
              border: `2.5px solid ${it.color}`,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <span style={{ fontFamily: FONT_SANS, fontSize: OFFSCREEN_NAME_FONT_PX, fontWeight: 800, color: '#ffffff', whiteSpace: 'nowrap', textShadow: TEXT_SHADOW }}>{it.name}</span>
          </div>
        </div>
      ))}
    </>
  );
}

/** 過橋名牌（T-20261202-02 B）：被跟拍對象正在過橋時，畫面下方置中顯示橋名（OSM 原文） */
function BridgePlate({ plate, alpha, width, height }: { plate: BridgePlateWindow; alpha: number; width: number; height: number }) {
  const shownName = truncateBridgePlateName(plate.name, width);
  const r = bridgePlateRect(shownName, width, height, plate.lifted);
  const rise = (1 - alpha) * 14;
  return (
    <div
      style={{
        position: 'absolute',
        left: r.x0,
        top: r.y0,
        width: r.x1 - r.x0,
        height: r.y1 - r.y0,
        boxSizing: 'border-box',
        borderRadius: (r.y1 - r.y0) / 2,
        background: 'rgba(14,16,38,0.82)',
        border: `2.5px solid ${WORLD_LABEL_COLOR.bridge}`,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 14,
        opacity: alpha,
        transform: `translateY(${rise}px)`,
      }}
    >
      <svg width={BRIDGE_PLATE_ICON_PX} height={42} viewBox="0 0 58 34" aria-hidden>
        <path d="M2 24 H56 M8 24 V32 M50 24 V32 M29 24 V32" stroke={WORLD_LABEL_COLOR.bridge} strokeWidth={4} strokeLinecap="round" fill="none" />
        <path d="M4 24 Q29 -2 54 24" stroke={WORLD_LABEL_COLOR.bridge} strokeWidth={4} fill="none" strokeLinecap="round" />
        <path d="M16 24 V13 M29 24 V8 M42 24 V13" stroke={WORLD_LABEL_COLOR.bridge} strokeWidth={3} strokeLinecap="round" />
      </svg>
      <span style={{ fontFamily: FONT_SANS, fontSize: BRIDGE_PLATE_FONT_PX, fontWeight: 900, color: '#ffffff', letterSpacing: 2, whiteSpace: 'nowrap', textShadow: TEXT_SHADOW }}>{shownName}</span>
    </div>
  );
}

function FinishBanner({ frame, startFrame, endFrame, elapsedMs, distKm, hasFinisher }: { hasFinisher: boolean; frame: number; startFrame: number; endFrame: number; elapsedMs: number; distKm: number }) {
  if (frame < startFrame || frame >= endFrame) return null;
  // 橫幅只留在抵達的那一下；拉遠看全程時要退場，不蓋住軌跡
  const outEnd = Math.min(endFrame - 2, startFrame + MAP3D_FINISH_BANNER_FRAMES);
  const opacity = interpolate(frame, [startFrame + 8, startFrame + 28, outEnd - 24, outEnd], [0, 1, 1, 0], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
  const scale = interpolate(frame, [startFrame + 8, startFrame + 30], [0.86, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
  return (
    <AbsoluteFill style={{ opacity }}>
      <div style={{ position: 'absolute', left: FINISH_BANNER_RECT.x0, width: FINISH_BANNER_RECT.x1 - FINISH_BANNER_RECT.x0, top: FINISH_BANNER_RECT.y0, textAlign: 'center', transform: `scale(${scale})` }}>
        <div style={{ fontFamily: FONT_SANS, fontSize: 128, lineHeight: 1.05, fontWeight: 900, color: '#ffffff', letterSpacing: 12, textShadow: '0 6px 30px rgba(10,10,50,0.9), 0 0 4px #000' }}>{hasFinisher ? '抵達終點' : '騎乘結束'}</div>
        <div style={{ fontFamily: FONT_SANS, fontSize: 54, lineHeight: 1.08, color: '#ffe9a8', fontWeight: 800, marginTop: 8, textShadow: TEXT_SHADOW }}>
          {distKm.toFixed(1)} km · {formatClock(elapsedMs)}
        </div>
      </div>
    </AbsoluteFill>
  );
}

// ───────────────────────── 組合 ─────────────────────────

export interface Map3dOverlaysProps {
  scene: RecapScene;
  adapted: AdaptedPaintedScene;
  timeline: PaintedTimeline;
  cam: DroneCameraFrame;
  riders: readonly Map3dRiderState[];
  heightAt: (x: number, z: number) => number;
  frame: number;
  width: number;
  height: number;
  /** 個人版的車手名稱；公版為 null */
  personalName: string | null;
  /** 沿線地名與場景地名的候選，以及這一格要顯示的（planWorldLabels 預先算好） */
  labelCandidates: readonly WorldLabelCandidate[];
  plannedLabels: readonly PlannedWorldLabel[];
  /** 路名牌候選與這一格要顯示的（同一個排程算好） */
  roadSigns: readonly RoadSignCandidate[];
  plannedRoadSigns: readonly PlannedWorldLabel[];
  /** 終點拉遠時底圖上的縣市鄉鎮名 */
  overviewPlaces: OverviewPlacePlan;
  /** 這一格的排行榜（planLeaderboard 預先算好）；單人活動為 null，左上改用小膠囊 */
  board: PlannedBoardFrame | null;
  standings: ReadonlyMap<string, RaceTrack>;
  /** 數據列的字級倍率（整支影片固定，planStatsScale） */
  statsScale: number;
  /** 被跟拍對象目前所在行政區（沒有區段為 null，不顯示） */
  district: DistrictDisplay | null;
  /** 這一格的過橋名牌（bridgePlateAt）；沒有為 null */
  bridgePlate?: { window: BridgePlateWindow; alpha: number } | null;
  /** 無路線活動各車手局部軌跡；有路線活動省略 */
  localTrails?: readonly LocalRiderTrail[];
  /** 個人版主角 riderId；公版為 null */
  focusRiderId?: string | null;
  /** 唯一保留已騎過歷史軌跡線的車手 id（團體版＝領騎者或騎最遠者；個人版＝主角） */
  retainedTrailRiderId?: string | null;
}

export function Map3dOverlays(props: Map3dOverlaysProps) {
  const { scene, adapted, timeline, cam, riders, heightAt, frame, width, height, personalName, labelCandidates, plannedLabels, roadSigns, plannedRoadSigns, overviewPlaces, board, standings, statsScale, district, bridgePlate, localTrails, focusRiderId = null, retainedTrailRiderId = null } = props;
  const subject = riders.find((r) => r.id === cam.subjectId) ?? null;
  const videoMs = (frame / timeline.fps) * 1000;
  const actT = timeline.activityTimeAtVideoMs(videoMs);
  const startRef = timeline.activityStartMs;
  const endRef = timeline.activityEndMs;
  const elapsedMs = clamp(actT - startRef, 0, Math.max(0, endRef - startRef));
  const introSeg = timeline.segments.find((s) => s.kind === 'intro');
  const finishSeg = timeline.segments.find((s) => s.kind === 'finish');
  const cells = buildStatCells({ subject, hasElevation: adapted.hasElevation, elapsedMs });
  const hasFinisher = [...standings.values()].some(({ track, arrivalMs }) => (!focusRiderId || track.riderId === focusRiderId) && arrivalMs !== null && actT >= arrivalMs);
  const who = subject
    ? personalName !== null
      ? `個人版 · ${subject.name}`
      : cam.subjectReason === 'leader'
        ? `領騎 · ${subject.name}`
        : `主集團 · ${subject.name}`
    : null;
  const solo = !board && riders[0] ? standings.get(riders[0].id) : undefined;
  const inFinish = Boolean(finishSeg && frame >= finishSeg.startFrame);
  const soloIncomplete = solo && boardRiderAt(solo, actT, true, inFinish).incomplete;
  const headDistM = subject ? subject.distM : null;
  const showHud = !finishSeg || frame < finishSeg.endFrame;
  const finalElapsed = Math.max(0, endRef - startRef);

  const districtHeightPx = district ? districtStripLayout(district.text, MINI).heightPx : 0;

  return (
    <AbsoluteFill style={{ pointerEvents: 'none' }}>
      {introSeg && (
        <IntroTitle
          title={scene.event.title}
          dateText={formatEventDateTaiwan(scene.event.startsAt)}
          riderCount={scene.riders.length}
          frame={frame}
          durationFrames={introSeg.durationFrames}
        />
      )}
      {showHud && (
        <>
          {(!introSeg || frame >= introSeg.endFrame - 20) && (
          <>
            <WorldLabels cam={cam} riders={riders} subjectId={cam.subjectId} candidates={labelCandidates} planned={plannedLabels} heightAt={heightAt} width={width} height={height} boardRows={boardRowCount(scene.riders.length)} boardOpts={{ hasFooter: Boolean(board?.pagingActive), hasPinned: Boolean(board?.pinnedRow) }} districtHeightPx={districtHeightPx} fade={1 - clamp(Math.max((cam.overview ?? 0) * 3, finishSeg ? (frame - finishSeg.startFrame) / MAP3D_LABEL_FADE_FRAMES : 0), 0, 1)} />
            <RoadSigns cam={cam} signs={roadSigns} planned={plannedRoadSigns} heightAt={heightAt} width={width} height={height} fade={1 - clamp(Math.max((cam.overview ?? 0) * 3, finishSeg ? (frame - finishSeg.startFrame) / MAP3D_LABEL_FADE_FRAMES : 0), 0, 1)} />
            <OffscreenArrows cam={cam} riders={riders} subjectId={cam.subjectId} width={width} height={height} fade={1 - clamp(Math.max((cam.overview ?? 0) * 3, finishSeg ? (frame - finishSeg.startFrame) / MAP3D_LABEL_FADE_FRAMES : 0), 0, 1)} />
          </>
          )}
          <OverviewPlaces plan={overviewPlaces} cam={cam} heightAt={heightAt} width={width} height={height} frame={frame} />
          <StatsBar cells={cells} scale={statsScale} frame={frame} />
          {board ? <Leaderboard plan={board} riders={riders} standings={standings} subjectId={cam.subjectId} personalRiderId={focusRiderId} nowMs={actT} inFinish={inFinish} frame={frame} /> : soloIncomplete ? <WhoCapsule who={`${solo.track.name} · 未完成`} frame={frame} /> : who && <WhoCapsule who={who} frame={frame} />}
          <MiniMap adapted={adapted} riders={riders} subjectId={cam.subjectId} headDistM={headDistM} district={district} frame={frame} localTrails={localTrails} focusRiderId={focusRiderId} retainedTrailRiderId={retainedTrailRiderId} />
          <ElevationProfile adapted={adapted} headDistM={headDistM} eleM={subject && adapted.hasElevation ? subject.eleM : null} frame={frame} />
          <PlaceTitleCaption timeline={timeline} frame={frame} />
          {bridgePlate && <BridgePlate plate={bridgePlate.window} alpha={bridgePlate.alpha} width={width} height={height} />}
        </>
      )}
      {finishSeg && (
        <FinishBanner hasFinisher={hasFinisher} frame={frame} startFrame={finishSeg.startFrame} endFrame={finishSeg.endFrame} elapsedMs={finalElapsed} distKm={adapted.totalRouteDistM / 1000} />
      )}
    </AbsoluteFill>
  );
}

// ───────────────────────── 片尾 ─────────────────────────

export function Map3dOutroCard({ scene, mapAttributions, durationFrames, frame }: { scene: RecapScene; mapAttributions: readonly string[]; durationFrames: number; frame: number }) {
  const opacity = interpolate(frame, [0, 14, durationFrames - 10, durationFrames], [0, 1, 1, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
  const lines = [...new Set([...mapAttributions, ...scene.attributions])];
  return (
    <AbsoluteFill style={{ background: 'linear-gradient(180deg, #0b0d26 0%, #1b1550 60%, #2a1a5e 100%)', opacity, justifyContent: 'center', alignItems: 'center' }}>
      <div style={{ textAlign: 'center', padding: '0 64px' }}>
        <div style={{ fontFamily: FONT_SANS, fontSize: 42, letterSpacing: 6, color: '#a9b6e8', fontWeight: 700 }}>{formatEventDateTaiwan(scene.event.startsAt)}</div>
        <div style={{ fontFamily: FONT_SANS, fontSize: scene.event.title.length > 20 ? 68 : scene.event.title.length > 12 ? 82 : 98, fontWeight: 900, color: '#ffffff', marginTop: 20, lineHeight: 1.2 }}>{scene.event.title}</div>
        <div style={{ fontFamily: FONT_SANS, fontSize: 56, fontWeight: 800, color: '#7df3ff', marginTop: 52, letterSpacing: 3 }}>CycleEagleEye</div>
        <div style={{ marginTop: 56, fontFamily: FONT_SANS, fontSize: 42, color: '#8e9acb', lineHeight: 1.45 }}>
          {lines.map((l) => (
            <div key={l}>{l}</div>
          ))}
        </div>
      </div>
    </AbsoluteFill>
  );
}
