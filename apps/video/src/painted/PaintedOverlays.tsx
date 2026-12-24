/**
 * 團騎紀念片 2D 疊層元件（recap-painted 第二版）：
 * 1. 片頭活動標題與日期（大字書法／溫潤手繪風，淡入淡出）；
 * 2. 上方坡度圖進度條（第二版新增，取代原本的「里程」「爬升」兩個數字框）：
 *    - 形狀為路線海拔剖面，已完成部分跟著第一名（里程最遠、未截斷）填色；
 *    - 剖面上顯示每位車手彩色光點，截斷車手在截斷點柔和淡出；
 *    - 旁列目前里程、累積爬升、當下坡度（%）（以第一名前後約 200 m 計算）；
 *    - 沒有海拔時退化為單純里程進度條，不顯示坡度與假爬升；
 * 3. 右下角半透明蒙版金色彗星 GPS 軌跡小地圖（維持現狀不動）；
 * 4. 車手頭上標籤（第二版新增，於 Kuwahara 後製外 2D 精準投影確保清晰）：
 *    - 車手顏色暱稱＋上方「⚡ 即時功率」（估算加「估」、null 不顯示數字）；
 *    - 遠景自動縮小與淡出、確定性避讓不擠成一團，截斷車手淡出時同步淡出；
 * 5. 幾乎全寬的手寫／書法地名大字（含遠山山名 `peak`）；
 * 6. 終點慶祝手繪水彩煙火、彩帶與「完成挑戰」。
 */
import type { RecapScene } from '@cgel/shared';
import { useMemo } from 'react';
import { AbsoluteFill, Easing, interpolate } from 'remotion';
import * as THREE from 'three';
import { createRng } from '../toon/prng.js';
import { sampleRouteAtDistance } from '../toon/routeMath.js';
import type { ToonRoutePoint } from '../toon/types.js';
import {
  FONT_CALLIGRAPHY,
  FONT_SANS,
  FONT_SERIF,
  PAINTED_ALPINE_ELEVATION_M,
  PAINTED_RIDER_LABEL_FADE_END_M,
  PAINTED_RIDER_LABEL_FADE_START_M,
  PAINTED_RIDER_LABEL_HEAD_OFFSET_M,
  paintedRiderDistanceScale,
  PAINTED_ROUTE_TANGENT_WINDOW_M,
} from './constants.js';
import type { PaintedCameraFrame, SummitSpotlightCameraInfo } from './paintedDirector.js';
import { evaluateMap3dRidersAtVideoMs, type EvaluateMap3dRidersOptions } from '../map3d/riderStates.js';
import {
  computeLeaderProgress,
  formatRiderPowerLabel,
  sampleRouteElevationAtDist,
  type AdaptedPaintedScene,
  type PaintedRiderState,
} from './sceneAdapter.js';
import { projectToScreen } from '../shared/droneCamera.js';
import type { Rect } from '../shared/hudLayout.js';
import {
  layoutWorshipPlaceLabels,
  type WorshipPlaceKind,
  type WorshipPlaceLabel,
} from './streetPlaceLabels.js';
import { buildShotVignettes, evaluateVignettesAtFrame, measureVehicleScreenBounds } from './trafficVignettes.js';
import { makeCarvedHeightAt } from './terrainMesh.js';
import { makeHeightAt } from '../map3d/geometry.js';
import type { MapWorldIndex } from '../map3d/world.js';
import type { PaintedTimeline, ScheduledPlaceTitle } from './types.js';

/** 確定性格式化活動日期（UTC+8 台灣時間 YYYY · MM · DD） */
export function formatEventDateTaiwan(epochMs: number): string {
  const tw = new Date(epochMs + 8 * 3600_000);
  const y = tw.getUTCFullYear();
  const m = String(tw.getUTCMonth() + 1).padStart(2, '0');
  const d = String(tw.getUTCDate()).padStart(2, '0');
  return `${y} · ${m} · ${d}`;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

// ───────────────────────── 1. 片頭活動標題與日期 ─────────────────────────

function IntroTitleOverlay({
  title,
  dateText,
  riderCount,
  frame,
  durationFrames,
}: {
  title: string;
  dateText: string;
  riderCount: number;
  frame: number;
  durationFrames: number;
}) {
  if (frame < 0 || frame >= durationFrames) return null;

  const opacity = interpolate(
    frame,
    [8, 28, durationFrames - 36, durationFrames - 10],
    [0, 1, 1, 0],
    { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' },
  );
  const riseY = interpolate(frame, [8, 34], [32, 0], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
    easing: Easing.out(Easing.cubic),
  });
  const titleFontSize = title.length <= 6 ? 132 : title.length <= 8 ? 110 : title.length <= 15 ? 92 : 78;

  return (
    <div
      style={{
        position: 'absolute',
        inset: 0,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '0 56px',
        background: 'radial-gradient(ellipse 78% 24% at center, rgba(19,44,61,0.43), transparent)',
        opacity,
        transform: `translateY(${riseY.toFixed(1)}px)`,
        pointerEvents: 'none',
      }}
    >
      <div
        style={{
          fontFamily: FONT_SANS,
          fontSize: 44,
          fontWeight: 700,
          letterSpacing: 6,
          color: '#fffdf7',
          textShadow: '0 3px 16px rgba(18, 42, 68, 0.52)',
          padding: '10px 28px',
          borderRadius: 999,
          background: 'rgba(22, 46, 72, 0.34)',
          border: '1.5px solid rgba(255, 253, 245, 0.35)',
        }}
      >
        {dateText}
      </div>

      <div
        style={{
          marginTop: 28,
          fontFamily: FONT_CALLIGRAPHY,
          fontSize: titleFontSize,
          textWrap: 'balance',
          fontWeight: 600,
          lineHeight: 1.18,
          letterSpacing: 10,
          textAlign: 'center',
          color: '#fffef9',
          textShadow:
            '0 6px 28px rgba(15, 36, 58, 0.56), 0 2px 6px rgba(15, 36, 58, 0.42)',
        }}
      >
        {title}
      </div>

      <svg width={320} height={16} viewBox="0 0 320 16" style={{ marginTop: 20 }}>
        <path
          d="M 14 9 Q 110 3 160 8 T 306 7"
          fill="none"
          stroke="#fef3c7"
          strokeWidth={4}
          strokeLinecap="round"
          strokeOpacity={0.85}
        />
      </svg>

      <div
        style={{
          marginTop: 18,
          fontFamily: FONT_SERIF,
          fontSize: 46,
          fontWeight: 600,
          letterSpacing: 5,
          color: '#fef9e7',
          textShadow: '0 2px 12px rgba(15, 36, 58, 0.52)',
        }}
      >
        團騎紀念 · 共 {riderCount} 位車友同行
      </div>
    </div>
  );
}

// ───────────────────────── 2. 上方坡度圖進度條（第二版） ─────────────────────────

function formatGradeBadge(gradePct: number): { text: string; color: string; bg: string } {
  const rounded = Math.round(gradePct * 10) / 10;
  const sign = rounded > 0.05 ? '+' : '';
  const text = `${sign}${rounded.toFixed(1)}%`;
  if (rounded >= 6.0) return { text, color: '#b91c1c', bg: 'rgba(254, 226, 226, 0.92)' };
  if (rounded >= 2.5) return { text, color: '#b45309', bg: 'rgba(254, 243, 199, 0.92)' };
  if (rounded <= -2.5) return { text, color: '#0369a1', bg: 'rgba(224, 242, 254, 0.92)' };
  return { text, color: '#334155', bg: 'rgba(241, 245, 249, 0.92)' };
}

function formatElapsedHms(elapsedMs: number): string {
  const seconds = Math.max(0, Math.floor(elapsedMs / 1000));
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map((n) => String(n).padStart(2, '0'))
    .join(':');
}

function TopElevationProgressBar({
  title,
  elapsedMs,
  adapted,
  riders,
  opacity,
  focusRiderId,
}: {
  title: string;
  elapsedMs: number;
  adapted: AdaptedPaintedScene;
  riders: readonly PaintedRiderState[];
  opacity: number;
  /** 坡頂特寫時鎖定上方里程、海拔、爬升與坡度對齊畫面上的車手 */
  focusRiderId?: string | null;
}) {
  const leaderSummary = useMemo(() => {
    if (focusRiderId) {
      const focused = riders.find((r) => r.id === focusRiderId && r.active);
      if (focused) return computeLeaderProgress(adapted, [focused]);
    }
    return computeLeaderProgress(adapted, riders);
  }, [adapted, riders, focusRiderId]);

  // 剖面圖 SVG 尺寸與預計算（橫軸里程、縱軸真實海拔）
  const chartW = 480;
  const chartH = 118;
  const padL = 14;
  const padR = 14;
  const padT = 16;
  const padB = 14;
  const plotW = chartW - padL - padR;
  const plotH = chartH - padT - padB;

  const profileGeo = useMemo(() => {
    if (!adapted.hasElevation || adapted.totalRouteDistM <= 1e-3) return null;
    const minE = adapted.minElevationM ?? 0;
    const maxE = adapted.maxElevationM ?? minE + 10;
    // 保留至少 30 m 視覺跨幅，避免極平路段放大成鋸齒假山
    const spanE = Math.max(30, maxE - minE);
    const baseE = minE - spanE * 0.08;
    const topE = maxE + spanE * 0.1;
    const normSpan = Math.max(1, topE - baseE);

    const sampleN = 84;
    const pts: Array<{ x: number; y: number; distM: number; eleM: number }> = [];
    for (let i = 0; i <= sampleN; i++) {
      const frac = i / sampleN;
      const distM = frac * adapted.totalRouteDistM;
      const eleM = sampleRouteElevationAtDist(adapted, distM) ?? minE;
      const x = padL + frac * plotW;
      const y = padT + plotH - ((eleM - baseE) / normSpan) * plotH;
      pts.push({ x, y, distM, eleM });
    }

    const lineD = pts
      .map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
      .join(' ');
    const baseY = padT + plotH;
    const areaD = `${lineD} L ${(padL + plotW).toFixed(1)} ${baseY.toFixed(1)} L ${padL.toFixed(1)} ${baseY.toFixed(1)} Z`;

    const toChartPoint = (distM: number) => {
      const clampedD = clamp(distM, 0, adapted.totalRouteDistM);
      const frac = clampedD / adapted.totalRouteDistM;
      const eleM = sampleRouteElevationAtDist(adapted, clampedD) ?? minE;
      return {
        x: padL + frac * plotW,
        y: padT + plotH - ((eleM - baseE) / normSpan) * plotH,
      };
    };

    return { lineD, areaD, toChartPoint };
  }, [adapted, plotW, plotH]);

  if (opacity <= 0.01) return null;

  const seconds = Math.max(0, Math.floor(elapsedMs / 1000));
  const elapsed = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(n => String(n).padStart(2, '0')).join(':');
  const distKm = (Math.max(0, leaderSummary.distM) / 1000).toFixed(2);
  const totalKmText = (Math.max(0, leaderSummary.totalDistM) / 1000).toFixed(
    leaderSummary.totalDistM >= 100_000 ? 0 : leaderSummary.totalDistM >= 10_000 ? 1 : 2,
  );
  const clipW = padL + leaderSummary.progressRatio * plotW;
  const visibleRiders = riders.filter((r) => r.active && r.opacity > 0.02);
  const gradeBadge =
    leaderSummary.gradePct !== null ? formatGradeBadge(leaderSummary.gradePct) : null;

  return (
    <div
      style={{
        position: 'absolute',
        top: 40,
        left: 32,
        right: 32,
        opacity,
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
        fontFamily: FONT_SANS,
      }}
    >
      {/* 上方精簡標題列 */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <div
          style={{
            padding: '8px 22px',
            borderRadius: 999,
            background: 'rgba(255, 252, 244, 0.82)',
            border: '1.5px solid rgba(44, 72, 92, 0.14)',
            boxShadow: '0 6px 18px rgba(16, 38, 58, 0.14)',
            color: '#1f374b',
            fontSize: 38,
            fontWeight: 700,
            letterSpacing: 1,
            maxWidth: 640,
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}
        >
          {title}
        </div>
        <div style={{ marginLeft: 'auto', padding: '8px 16px', borderRadius: 999,
          background: 'rgba(24, 44, 64, 0.65)', color: '#fffaf0', fontSize: 38,
          fontWeight: 700, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
          {elapsed}
        </div>
        {leaderSummary.eleM !== null && (
          <div
            style={{
              flexShrink: 0,
              padding: '8px 20px',
              borderRadius: 999,
              background: 'rgba(24, 44, 64, 0.56)',
              border: '1.5px solid rgba(255, 255, 255, 0.24)',
              color: '#f8fbff',
              fontSize: 42,
              fontWeight: 700,
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            海拔 {Math.round(leaderSummary.eleM)} m
          </div>
        )}
      </div>

      {/* 主坡度進度條卡片（無海拔時自動退化為單純里程進度條） */}
      <div
        style={{
          padding: '14px 18px',
          borderRadius: 24,
          background: 'rgba(255, 253, 247, 0.86)',
          border: '1.5px solid rgba(44, 72, 92, 0.16)',
          boxShadow: '0 10px 26px rgba(16, 38, 58, 0.16)',
          display: 'flex',
          alignItems: 'center',
          gap: 16,
        }}
      >
        {/* 左側：海拔剖面進度圖 或 無海拔單純里程進度條 */}
        <div style={{ flex: '1 1 460px', minWidth: 0 }}>
          {profileGeo ? (
            <svg
              width="100%"
              height={chartH}
              viewBox={`0 0 ${chartW} ${chartH}`}
              style={{ display: 'block', overflow: 'visible' }}
            >
              <defs>
                <linearGradient id="painted-elev-done-fill" x1="0%" y1="0%" x2="0%" y2="100%">
                  <stop offset="0%" stopColor="#16a34a" stopOpacity="0.58" />
                  <stop offset="55%" stopColor="#22c55e" stopOpacity="0.30" />
                  <stop offset="100%" stopColor="#86efac" stopOpacity="0.10" />
                </linearGradient>
                <linearGradient id="painted-elev-todo-fill" x1="0%" y1="0%" x2="0%" y2="100%">
                  <stop offset="0%" stopColor="#64748b" stopOpacity="0.18" />
                  <stop offset="100%" stopColor="#94a3b8" stopOpacity="0.05" />
                </linearGradient>
                <clipPath id="painted-elev-done-clip">
                  <rect x={0} y={0} width={clipW} height={chartH} />
                </clipPath>
              </defs>

              {/* 底線 */}
              <line
                x1={padL}
                y1={padT + plotH}
                x2={padL + plotW}
                y2={padT + plotH}
                stroke="rgba(51, 65, 85, 0.2)"
                strokeWidth={1.5}
              />

              {/* 未完成整段底色與輪廓 */}
              <path d={profileGeo.areaD} fill="url(#painted-elev-todo-fill)" />
              <path
                d={profileGeo.lineD}
                fill="none"
                stroke="rgba(71, 85, 105, 0.42)"
                strokeWidth={2.6}
                strokeLinecap="round"
                strokeLinejoin="round"
              />

              {/* 已完成區段填色（跟著第一名前進） */}
              <g clipPath="url(#painted-elev-done-clip)">
                <path d={profileGeo.areaD} fill="url(#painted-elev-done-fill)" />
                <path
                  d={profileGeo.lineD}
                  fill="none"
                  stroke="#15803d"
                  strokeWidth={3.6}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </g>

              {/* 第一名進度垂線 */}
              {leaderSummary.leader && (
                <line
                  x1={clipW}
                  y1={profileGeo.toChartPoint(leaderSummary.distM).y}
                  x2={clipW}
                  y2={padT + plotH}
                  stroke="#15803d"
                  strokeOpacity={0.38}
                  strokeWidth={1.8}
                  strokeDasharray="4 4"
                />
              )}

              {/* 每位車手在剖面上的彩色光點（截斷車手依 opacity 柔和淡出） */}
              {visibleRiders.map((r) => {
                const pt = profileGeo.toChartPoint(r.distM);
                const isLeader = leaderSummary.leader?.id === r.id;
                return (
                  <g key={r.id} opacity={r.opacity}>
                    {isLeader && (
                      <circle
                        cx={pt.x}
                        cy={pt.y}
                        r={12}
                        fill={r.color}
                        fillOpacity={0.24}
                      />
                    )}
                    <circle
                      cx={pt.x}
                      cy={pt.y}
                      r={isLeader ? 7.2 : 5.6}
                      fill={r.color}
                      stroke="#fffdf7"
                      strokeWidth={2.2}
                    />
                  </g>
                );
              })}
            </svg>
          ) : (
            /* 沒有海拔時：單純里程進度條，不畫假坡度，不造假 */
            <svg
              width="100%"
              height={68}
              viewBox={`0 0 ${chartW} 68`}
              style={{ display: 'block', overflow: 'visible' }}
            >
              <rect
                x={padL}
                y={28}
                width={plotW}
                height={12}
                rx={6}
                fill="rgba(100, 116, 139, 0.22)"
              />
              <rect
                x={padL}
                y={28}
                width={Math.max(0, leaderSummary.progressRatio * plotW)}
                height={12}
                rx={6}
                fill="#16a34a"
              />
              {visibleRiders.map((r) => {
                const frac =
                  adapted.totalRouteDistM > 1e-3
                    ? clamp(r.distM / adapted.totalRouteDistM, 0, 1)
                    : 0;
                const cx = padL + frac * plotW;
                const isLeader = leaderSummary.leader?.id === r.id;
                return (
                  <g key={r.id} opacity={r.opacity}>
                    <circle
                      cx={cx}
                      cy={34}
                      r={isLeader ? 8.5 : 6.2}
                      fill={r.color}
                      stroke="#fffdf7"
                      strokeWidth={2.2}
                    />
                  </g>
                );
              })}
            </svg>
          )}
        </div>

        {/* 右側：目前里程、累積爬升、當下坡度（無海拔時僅顯示里程） */}
        <div
          style={{
            width: 448,
            flexShrink: 0,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            borderLeft: '1.5px solid rgba(44, 72, 92, 0.12)',
            paddingLeft: 16,
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'baseline',
              justifyContent: 'space-between',
              whiteSpace: 'nowrap',
            }}
          >
            <span style={{ fontSize: 42, fontWeight: 700, color: '#51697c' }}>里程</span>
            <span
              style={{
                fontSize: 54,
                fontWeight: 800,
                color: '#1b3144',
                lineHeight: 1.05,
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {distKm}
              <span style={{ fontSize: 42, fontWeight: 700, marginLeft: 4, color: '#2563eb' }}>
                /{totalKmText} km
              </span>
            </span>
          </div>

          {leaderSummary.hasElevation && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                whiteSpace: 'nowrap',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
                <span style={{ fontSize: 42, fontWeight: 700, color: '#51697c' }}>爬升</span>
                <span
                  style={{
                    fontSize: 44,
                    fontWeight: 800,
                    color: '#1b3144',
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  +{Math.round(leaderSummary.gainM ?? 0)}
                  <span style={{ fontSize: 42, fontWeight: 700, marginLeft: 3, color: '#d97706' }}>
                    m
                  </span>
                </span>
              </div>

              {gradeBadge && (
                <div
                  style={{
                    padding: '4px 12px',
                    borderRadius: 999,
                    background: gradeBadge.bg,
                    color: gradeBadge.color,
                    fontSize: 42,
                    fontWeight: 800,
                    fontVariantNumeric: 'tabular-nums',
                    border: `1.5px solid ${gradeBadge.color}33`,
                  }}
                >
                  {gradeBadge.text}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ───────────────────────── 3. 車手頭上標籤（暱稱＋⚡ 即時功率，第二版） ─────────────────────────

interface ProjectedRiderLabel {
  rider: PaintedRiderState;
  screenX: number;
  screenY: number;
  camDist: number;
  scale: number;
  opacity: number;
  powerText: string | null;
  box: Rect;
}

/**
 * 將 3D 世界座標用與 DeterministicCamera 完全相同的透視相機投影至 2D 畫面像素座標（純函式）。
 */
export function projectWorldPointToScreen(
  worldPos: [number, number, number],
  camPose: Pick<PaintedCameraFrame, 'position' | 'target' | 'fov'>,
  width: number,
  height: number,
): { x: number; y: number; camDist: number; visible: boolean } {
  const cam = new THREE.PerspectiveCamera(camPose.fov, width / Math.max(1, height), 0.6, 35000);
  cam.position.set(camPose.position[0], camPose.position[1], camPose.position[2]);
  cam.lookAt(camPose.target[0], camPose.target[1], camPose.target[2]);
  cam.updateMatrixWorld();
  cam.updateProjectionMatrix();

  const p = new THREE.Vector3(worldPos[0], worldPos[1], worldPos[2]);
  const camDist = p.distanceTo(cam.position);

  // 檢查是否在相機前方（相機視角空間 z < 0 為前方）
  const viewPos = p.clone().applyMatrix4(cam.matrixWorldInverse);
  if (viewPos.z >= -0.6) {
    return { x: -9999, y: -9999, camDist, visible: false };
  }

  p.project(cam);
  const x = (p.x * 0.5 + 0.5) * width;
  const y = (-p.y * 0.5 + 0.5) * height;
  const inBounds = x >= 44 && x <= width - 44 && y >= 210 && y <= height - 80;
  return { x, y, camDist, visible: inBounds };
}

function computePlacedRiderLabels(
  riders: readonly PaintedRiderState[],
  camPose: PaintedCameraFrame,
  width: number,
  height: number,
  globalOpacity: number,
  obstacle?: ReturnType<typeof measureVehicleScreenBounds>,
): ProjectedRiderLabel[] {
  if (globalOpacity <= 0.01) return [];

  const raw: Omit<ProjectedRiderLabel, 'box'>[] = [];
  for (const r of riders) {
    if (!r.active || r.opacity <= 0.02) continue;
    const camDist0 = Math.hypot(camPose.position[0] - r.worldX, camPose.position[1] - r.worldY, camPose.position[2] - r.worldZ);
    const proj = projectWorldPointToScreen(
      [r.worldX, r.worldY + PAINTED_RIDER_LABEL_HEAD_OFFSET_M * paintedRiderDistanceScale(camDist0), r.worldZ],
      camPose,
      width,
      height,
    );
    if (!proj.visible) continue;

    // 依相機距離平滑縮放與遠景淡出（避免遠景與升空時標籤擠成一團）
    const distFade =
      1 -
      clamp(
        (proj.camDist - PAINTED_RIDER_LABEL_FADE_START_M) /
          Math.max(1, PAINTED_RIDER_LABEL_FADE_END_M - PAINTED_RIDER_LABEL_FADE_START_M),
        0,
        1,
      );
    const smoothDistFade = distFade * distFade * (3 - 2 * distFade);
    const opacity = r.opacity * smoothDistFade * globalOpacity;
    if (opacity <= 0.03) continue;

    // 配合 3D 地圖版 34° 俯角與長途鏡高：維持清晰可讀字級，遠景適度縮小
    const scale = clamp(1.08 - proj.camDist * 0.00075, 0.72, camPose.trackingRiders ? 0.88 : 1.06);
    const powerText = formatRiderPowerLabel(r.powerW, r.powerEstimated);

    raw.push({
      rider: r,
      screenX: proj.x,
      screenY: proj.y,
      camDist: proj.camDist,
      scale,
      opacity,
      powerText,
    });
  }

  // 近處優先定位，避免多個標籤互相遮蓋（確定性 2D 避讓）
  raw.sort((a, b) => a.camDist - b.camDist || a.rider.id.localeCompare(b.rider.id));

  const placed: ProjectedRiderLabel[] = [];
  for (const item of raw) {
    let y = item.screenY;
    const minDx = 240 * item.scale;
    const minDy = (item.powerText ? 132 : 76) * item.scale;
    let shifts = 0;

    // 優先留在頭盔旁，避免名牌跳到機車騎士上方。
    if (obstacle?.visible && item.screenX + minDx / 2 > obstacle.minX - 12 &&
        item.screenX - minDx / 2 < obstacle.maxX + 12 && y - minDy < obstacle.maxY + 12) {
      const left = obstacle.minX - minDx / 2 - 16;
      const right = obstacle.maxX + minDx / 2 + 16;
      if (y > obstacle.minY && obstacle.widthPx < 260 && left >= 180) item.screenX = left;
      else if (y > obstacle.minY && obstacle.widthPx < 260 && right <= width - 180) item.screenX = right;
      else y = Math.min(y, obstacle.minY - 18);
    }
    // Test the final clamped position so labels near the edge do not stack
    // after placement. Keep the nearest label when a dense group fills a column.
    item.screenX = clamp(item.screenX, 180, width - 180);
    while (shifts <= 3) {
      const collides = placed.some(
        (p) => Math.abs(p.screenX - item.screenX) < minDx && Math.abs(p.screenY - y) < minDy,
      );
      if (!collides) break;
      y -= minDy + 8;
      shifts++;
    }

    if (shifts > 3) continue;
    // 若上方空間仍擁擠（遠方密集集團），額外適度淡化較遠標籤
    const crowdFade = shifts >= 3 ? 0.35 : shifts === 2 ? 0.72 : 1.0;
    const finalOpacity = item.opacity * crowdFade;
    if (finalOpacity <= 0.04 || y < 290) continue;

    const sx = item.screenX;
    const halfW = 165 * item.scale;
    const h = (item.powerText ? 140 : 80) * item.scale;
    placed.push({
      ...item,
      screenX: sx,
      screenY: y,
      opacity: finalOpacity,
      box: { x0: sx - halfW, y0: y - h, x1: sx + halfW, y1: y },
    });
  }

  // 繪製順序改為遠到近，確保前景／特寫主角標籤永遠壓在最上層
  placed.sort((a, b) => b.camDist - a.camDist);
  return placed;
}

const WORSHIP_BADGE_ACCENT: Record<WorshipPlaceKind, string> = {
  temple: '#b23b2a',
  church: '#3b5773',
  place_of_worship: '#5a786d',
};

function WorshipPlaceLabelsOverlay({ labels }: { labels: readonly WorshipPlaceLabel[] }) {
  if (labels.length === 0) return null;
  return (
    <AbsoluteFill style={{ pointerEvents: 'none' }}>
      {labels.map((lb) => {
        const accent = WORSHIP_BADGE_ACCENT[lb.kind];
        return (
          <div
            key={lb.key}
            style={{
              position: 'absolute',
              left: lb.x,
              top: lb.y,
              transform: 'translate(-50%, -100%)',
              opacity: lb.opacity,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 8,
              padding: '5px 15px 5px 11px',
              borderRadius: 999,
              background: 'rgba(255, 251, 240, 0.9)',
              border: `2px solid ${accent}`,
              boxShadow: '0 4px 12px rgba(14, 34, 52, 0.2)',
              fontFamily: FONT_SANS,
              fontSize: 28,
              fontWeight: 700,
              color: '#233446',
              whiteSpace: 'nowrap',
            }}
          >
            <span
              style={{
                width: 10,
                height: 10,
                borderRadius: 5,
                background: accent,
                flexShrink: 0,
              }}
            />
            <span>{lb.name}</span>
          </div>
        );
      })}
    </AbsoluteFill>
  );
}

function RiderHeadLabelsOverlay({ projected }: { projected: readonly ProjectedRiderLabel[] }) {

  if (projected.length === 0) return null;

  return (
    <AbsoluteFill style={{ pointerEvents: 'none' }}>
      {projected.map((item) => {
        const isEst = item.rider.powerEstimated;
        const wattsOnly =
          item.rider.powerW !== null ? Math.max(0, Math.round(item.rider.powerW)) : null;

        return (
          <div
            key={item.rider.id}
            style={{
              position: 'absolute',
              left: item.screenX,
              top: item.screenY,
              transform: `translate(-50%, -100%) scale(${item.scale.toFixed(3)})`,
              transformOrigin: '50% 100%',
              opacity: item.opacity,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 3,
              fontFamily: FONT_SANS,
              whiteSpace: 'nowrap',
            }}
          >
            {/* 暱稱上方：⚡ 即時功率（powerW 為 null 時不渲染，估算加「估」） */}
            {item.powerText !== null && wattsOnly !== null && (
              <div
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '4px 16px',
                  borderRadius: 999,
                  background: 'rgba(18, 34, 52, 0.78)',
                  border: '1.5px solid rgba(255, 251, 235, 0.32)',
                  boxShadow: '0 4px 12px rgba(10, 24, 38, 0.28)',
                  fontSize: 42,
                  fontWeight: 800,
                  color: '#fef08a',
                  fontVariantNumeric: 'tabular-nums',
                  lineHeight: 1.15,
                }}
              >
                <span>⚡</span>
                <span style={{ color: '#fffef9' }}>{wattsOnly} W</span>
                {isEst && (
                  <span
                    style={{
                      marginLeft: 2,
                      padding: '1px 8px',
                      borderRadius: 8,
                      background: '#f59e0b',
                      color: '#1e293b',
                      fontSize: 42,
                      fontWeight: 800,
                      lineHeight: 1.05,
                    }}
                  >
                    估
                  </span>
                )}
              </div>
            )}

            {/* 車手暱稱：使用車手專屬顏色，配暖白柔底確保各種背景都清楚 */}
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 10,
                padding: '6px 20px 6px 14px',
                borderRadius: 999,
                background: 'rgba(255, 253, 247, 0.92)',
                border: `3px solid ${item.rider.color}`,
                boxShadow: '0 5px 14px rgba(14, 34, 52, 0.24)',
                lineHeight: 1.15,
                maxWidth: 340,
              }}
            >
              <span
                style={{
                  width: 16,
                  height: 16,
                  borderRadius: 8,
                  background: item.rider.color,
                  flexShrink: 0,
                }}
              />
              <span
                style={{
                  fontSize: 48,
                  fontWeight: 800,
                  color: item.rider.color,
                  letterSpacing: 1,
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
              >
                {item.rider.name}
              </span>
            </div>

            {/* 小指向箭頭連向車手頭頂 */}
            <div
              style={{
                width: 0,
                height: 0,
                borderLeft: '8px solid transparent',
                borderRight: '8px solid transparent',
                borderTop: `10px solid ${item.rider.color}`,
                marginTop: -2,
              }}
            />
          </div>
        );
      })}
    </AbsoluteFill>
  );
}

// ───────────────────────── 4. 半透明蒙版金色彗星 GPS 軌跡（維持現狀不動） ─────────────────────────

function projectRoute(
  route: readonly ToonRoutePoint[],
  boxW: number,
  boxH: number,
  pad: number,
) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const p of route) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.z < minZ) minZ = p.z;
    if (p.z > maxZ) maxZ = p.z;
  }
  const spanX = Math.max(1, maxX - minX);
  const spanZ = Math.max(1, maxZ - minZ);
  const usableW = boxW - pad * 2;
  const usableH = boxH - pad * 2;
  const scale = Math.min(usableW / spanX, usableH / spanZ);
  const offsetX = pad + (usableW - spanX * scale) / 2;
  const offsetY = pad + (usableH - spanZ * scale) / 2;

  const toSvg = (wx: number, wz: number) => ({
    x: offsetX + (wx - minX) * scale,
    y: offsetY + (wz - minZ) * scale,
  });

  const points = route.map((p) => ({ ...toSvg(p.x, p.z), distM: p.segmentDistM }));
  return { points, toSvg };
}

function toPathD(pts: ReadonlyArray<{ x: number; y: number }>): string {
  if (pts.length === 0) return '';
  return pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
}

function CometRouteMaskOverlay({
  adapted,
  activeRiders,
  pelotonDistM,
  frame,
  opacity,
}: {
  adapted: AdaptedPaintedScene;
  activeRiders: readonly PaintedRiderState[];
  pelotonDistM: number;
  frame: number;
  opacity: number;
}) {
  const width = 340;
  const height = 340;
  const pad = 42;

  const proj = useMemo(() => projectRoute(adapted.route, width, height, pad), [adapted.route]);
  const fullPath = useMemo(() => toPathD(proj.points), [proj.points]);

  const headSample = useMemo(
    () => sampleRouteAtDistance(adapted.route, pelotonDistM, PAINTED_ROUTE_TANGENT_WINDOW_M),
    [adapted.route, pelotonDistM],
  );
  const headSvg = proj.toSvg(headSample.x, headSample.z);

  const traversedPts = useMemo(() => {
    const pts: Array<{ x: number; y: number }> = [];
    for (const p of proj.points) {
      if (p.distM <= pelotonDistM) pts.push({ x: p.x, y: p.y });
    }
    pts.push(headSvg);
    return pts;
  }, [proj.points, pelotonDistM, headSvg]);

  const cometSegments = useMemo(() => {
    const tailLenM = Math.max(180, adapted.totalRouteDistM * 0.18);
    const steps = 18;
    const pts: Array<{ x: number; y: number }> = [];
    for (let i = 0; i <= steps; i++) {
      const frac = i / steps;
      const d = Math.max(0, pelotonDistM - tailLenM * (1 - frac));
      const s = sampleRouteAtDistance(adapted.route, d, PAINTED_ROUTE_TANGENT_WINDOW_M);
      pts.push(proj.toSvg(s.x, s.z));
    }
    const segs: Array<{ x1: number; y1: number; x2: number; y2: number; t: number }> = [];
    for (let i = 0; i < steps; i++) {
      segs.push({
        x1: pts[i]!.x,
        y1: pts[i]!.y,
        x2: pts[i + 1]!.x,
        y2: pts[i + 1]!.y,
        t: (i + 1) / steps,
      });
    }
    return segs;
  }, [adapted.route, adapted.totalRouteDistM, pelotonDistM, proj]);

  if (opacity <= 0.01) return null;
  const pulseR = 14 + Math.sin(frame * 0.24) * 2.5;

  return (
    <div
      style={{
        position: 'absolute',
        right: 26,
        bottom: 48,
        width,
        height,
        opacity,
        pointerEvents: 'none',
      }}
    >
      <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`}>
        <defs>
          <radialGradient id="painted-gps-mask" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#14293d" stopOpacity="0.46" />
            <stop offset="68%" stopColor="#17324a" stopOpacity="0.26" />
            <stop offset="100%" stopColor="#17324a" stopOpacity="0" />
          </radialGradient>
          <radialGradient id="painted-comet-glow" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#ffffff" stopOpacity="1" />
            <stop offset="32%" stopColor="#fef08a" stopOpacity="0.95" />
            <stop offset="68%" stopColor="#f59e0b" stopOpacity="0.48" />
            <stop offset="100%" stopColor="#f59e0b" stopOpacity="0" />
          </radialGradient>
        </defs>

        <circle cx={width / 2} cy={height / 2} r={width * 0.49} fill="url(#painted-gps-mask)" />

        <path
          d={fullPath}
          fill="none"
          stroke="rgba(255, 253, 245, 0.36)"
          strokeWidth={5.5}
          strokeLinecap="round"
          strokeLinejoin="round"
        />

        <path
          d={toPathD(traversedPts)}
          fill="none"
          stroke="#fbbf24"
          strokeOpacity={0.62}
          strokeWidth={4.4}
          strokeLinecap="round"
          strokeLinejoin="round"
        />

        {cometSegments.map((seg, i) => (
          <g key={i}>
            <line
              x1={seg.x1}
              y1={seg.y1}
              x2={seg.x2}
              y2={seg.y2}
              stroke="#f59e0b"
              strokeOpacity={seg.t * 0.44}
              strokeWidth={3.5 + seg.t * 10}
              strokeLinecap="round"
            />
            <line
              x1={seg.x1}
              y1={seg.y1}
              x2={seg.x2}
              y2={seg.y2}
              stroke="#fef9c3"
              strokeOpacity={seg.t * 0.92}
              strokeWidth={1.6 + seg.t * 4.2}
              strokeLinecap="round"
            />
          </g>
        ))}

        {activeRiders.map((r) => {
          const pt = proj.toSvg(r.sample.x, r.sample.z);
          return (
            <circle
              key={r.id}
              cx={pt.x}
              cy={pt.y}
              r={4.8}
              fill={r.color}
              fillOpacity={r.opacity * 0.92}
              stroke="#fffdf7"
              strokeOpacity={r.opacity * 0.85}
              strokeWidth={1.6}
            />
          );
        })}

        <circle cx={headSvg.x} cy={headSvg.y} r={pulseR + 8} fill="url(#painted-comet-glow)" />
        <circle cx={headSvg.x} cy={headSvg.y} r={7.5} fill="#fef08a" stroke="#f59e0b" strokeWidth={2} />
        <circle cx={headSvg.x} cy={headSvg.y} r={3.5} fill="#ffffff" />
      </svg>
    </div>
  );
}

// ───────────────────────── 5. 幾乎全寬書法地名與山名大字 ─────────────────────────

function PlaceTitleOverlay({
  activePlace,
  frame,
}: {
  activePlace: ScheduledPlaceTitle | undefined;
  frame: number;
}) {
  if (!activePlace) return null;
  const localFrame = frame - activePlace.startFrame;
  const dur = Math.max(1, activePlace.endFrame - activePlace.startFrame);
  if (localFrame < 0 || localFrame > dur) return null;

  const opacity = interpolate(localFrame, [0, 14, dur - 16, dur], [0, 1, 1, 0], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const driftY = interpolate(localFrame, [0, dur], [18, -10], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
    easing: Easing.out(Easing.cubic),
  });
  const scale = interpolate(localFrame, [0, 18, dur], [0.95, 1.0, 1.03], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const len = activePlace.name.length;
  const fontSize = len <= 4 ? 112 : len <= 7 ? 96 : 78;
  const letterSpacing = len <= 2 ? 36 : len <= 4 ? 18 : 8;

  return (
    <div
      style={{
        position: 'absolute',
        inset: 0,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        paddingBottom: 1030,
        opacity,
        transform: `translateY(${driftY.toFixed(1)}px) scale(${scale.toFixed(3)})`,
        pointerEvents: 'none',
      }}
    >
      <div
        style={{
          position: 'relative',
          width: '100%',
          boxSizing: 'border-box',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          padding: '28px 36px',
          background:
            'radial-gradient(ellipse 72% 60% at 50% 50%, rgba(20, 42, 66, 0.34) 0%, rgba(20, 42, 66, 0) 100%)',
        }}
      >
        <div
          style={{
            fontFamily: FONT_CALLIGRAPHY,
            fontSize,
            fontWeight: 500,
            letterSpacing,
            textIndent: letterSpacing,
            lineHeight: 1.1,
            color: '#fffef8',
            textAlign: 'center',
            maxWidth: '100%',
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            textShadow:
              '0 8px 34px rgba(14, 34, 54, 0.62), 0 2px 10px rgba(14, 34, 54, 0.52), 0 0 42px rgba(254, 243, 199, 0.35)',
          }}
        >
          {activePlace.name}
        </div>
        <svg width={440} height={18} viewBox="0 0 440 18" style={{ marginTop: 10 }}>
          <path
            d="M 20 11 Q 160 3 220 9 T 420 8"
            fill="none"
            stroke="#fef3c7"
            strokeWidth={3.6}
            strokeLinecap="round"
            strokeOpacity={0.82}
          />
        </svg>
        {activePlace.kind === 'peak' && activePlace.eleM != null && (
          <div
            style={{
              marginTop: 10,
              fontFamily: FONT_SERIF,
              fontSize: 46,
              fontWeight: 600,
              letterSpacing: 5,
              color: '#fef9e7',
              textShadow: '0 3px 14px rgba(14, 34, 54, 0.65)',
            }}
          >
            海拔 {Math.round(activePlace.eleM).toLocaleString('en-US')} m
          </div>
        )}
      </div>
    </div>
  );
}

// ───────────────────────── 5b. 坡頂逐人特寫字卡 ─────────────────────────

function SummitSpotlightCard({
  info,
  frame,
  activityStartMs,
  cloud,
}: {
  info: SummitSpotlightCameraInfo;
  frame: number;
  activityStartMs: number;
  cloud: number;
}) {
  if (cloud >= 0.85) return null;
  // 同一坡頂段落內多位車手切換時卡片保持穩定常駐，只在段落首尾柔和淡入淡出
  const segLocal = frame - info.segmentStartFrame;
  const segDur = Math.max(1, info.segmentEndFrame - info.segmentStartFrame);
  const fade = Math.min(8, Math.floor(segDur / 6));
  const segOpacity = interpolate(segLocal, [0, fade, segDur - fade, segDur], [0, 1, 1, 0], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const opacity = segOpacity * Math.max(0, 1 - cloud * 1.4);
  if (opacity <= 0.02) return null;

  const isMulti = info.riders.length > 1;
  const headerText = info.name ?? '坡頂特寫';
  const eleText =
    info.eleM !== null && Number.isFinite(info.eleM)
      ? `海拔 ${Math.round(info.eleM).toLocaleString('en-US')} m`
      : null;

  return (
    <div
      style={{
        position: 'absolute',
        left: 34,
        bottom: 66,
        maxWidth: 668,
        minWidth: 420,
        opacity,
        padding: isMulti ? '18px 24px 20px' : '20px 26px 22px',
        borderRadius: 26,
        background: 'rgba(255, 253, 246, 0.90)',
        border: '2px solid rgba(35, 62, 84, 0.18)',
        boxShadow: '0 14px 36px rgba(14, 34, 52, 0.28)',
        fontFamily: FONT_SANS,
        display: 'flex',
        flexDirection: 'column',
        gap: isMulti ? 10 : 12,
        pointerEvents: 'none',
      }}
    >
      {/* 上排：坡頂名稱（僅有真實地名時顯示，否則為泛用標示）＋真實海拔（有資料才顯示） */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 14,
          borderBottom: '1.5px solid rgba(35, 62, 84, 0.12)',
          paddingBottom: 10,
        }}
      >
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
          <svg width={32} height={26} viewBox="0 0 32 26" style={{ flexShrink: 0 }}>
            <path d="M2 23 L13 5 L20 15 L24 10 L30 23 Z" fill="#2d6a4f" />
            <path d="M13 5 L16 10 L10 10 Z" fill="#fffdf6" />
          </svg>
          <span
            style={{
              fontFamily: FONT_SERIF,
              fontSize: 38,
              fontWeight: 700,
              color: '#1b3144',
              letterSpacing: 2,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {headerText}
          </span>
        </div>

        {eleText && (
          <span
            style={{
              flexShrink: 0,
              padding: '4px 14px',
              borderRadius: 999,
              background: 'rgba(22, 66, 91, 0.12)',
              color: '#1d4963',
              fontSize: 32,
              fontWeight: 800,
              fontVariantNumeric: 'tabular-nums',
              whiteSpace: 'nowrap',
            }}
          >
            {eleText}
          </span>
        )}
      </div>

      {/* 下排：車手名與真實通過時間（1 人大字，多人小組條列清楚可讀） */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: isMulti ? 8 : 6 }}>
        {info.riders.map((r) => (
          <div
            key={r.riderId}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 18,
            }}
          >
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
              <span
                style={{
                  width: isMulti ? 16 : 20,
                  height: isMulti ? 16 : 20,
                  borderRadius: 999,
                  background: r.color,
                  border: '2.5px solid #fffdf6',
                  boxShadow: '0 2px 6px rgba(15, 34, 52, 0.25)',
                  flexShrink: 0,
                }}
              />
              <span
                style={{
                  fontSize: isMulti ? 38 : 52,
                  fontWeight: 800,
                  color: '#1b3144',
                  lineHeight: 1.12,
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
              >
                {r.name}
              </span>
            </div>

            <div
              style={{
                flexShrink: 0,
                display: 'inline-flex',
                alignItems: 'baseline',
                gap: 8,
                padding: isMulti ? '4px 14px' : '6px 16px',
                borderRadius: 14,
                background: 'rgba(24, 44, 64, 0.86)',
                color: '#fffaf0',
                fontVariantNumeric: 'tabular-nums',
                whiteSpace: 'nowrap',
              }}
            >
              <span style={{ fontSize: isMulti ? 26 : 30, fontWeight: 600, color: '#cbd5e1' }}>
                通過
              </span>
              <span style={{ fontSize: isMulti ? 34 : 42, fontWeight: 800, letterSpacing: 1 }}>
                {formatElapsedHms(r.passMs - activityStartMs)}
              </span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ───────────────────────── 6. 終點慶祝手繪煙火、彩帶與「完成挑戰」 ─────────────────────────

interface BurstDef {
  cx: number;
  cy: number;
  startSec: number;
  colorMain: string;
  colorSub: string;
  radius: number;
  rayCount: number;
}

const FINISH_BURSTS: readonly BurstDef[] = [
  { cx: 240, cy: 480, startSec: 0.15, colorMain: '#fbbf24', colorSub: '#fef08a', radius: 175, rayCount: 16 },
  { cx: 830, cy: 410, startSec: 0.65, colorMain: '#fb7185', colorSub: '#fecdd3', radius: 190, rayCount: 18 },
  { cx: 540, cy: 320, startSec: 1.25, colorMain: '#38bdf8', colorSub: '#e0f2fe', radius: 210, rayCount: 20 },
  { cx: 260, cy: 760, startSec: 1.95, colorMain: '#4ade80', colorSub: '#dcfce7', radius: 160, rayCount: 14 },
  { cx: 810, cy: 710, startSec: 2.45, colorMain: '#f59e0b', colorSub: '#fde68a', radius: 185, rayCount: 16 },
];

function FinishCelebrationOverlay({
  eventTitle,
  localFrame,
  durationFrames,
  fps,
  width,
  height,
}: {
  eventTitle: string;
  localFrame: number;
  durationFrames: number;
  fps: number;
  width: number;
  height: number;
}) {
  const t = localFrame / fps;

  const ribbons = useMemo(() => {
    const rng = createRng(8882026);
    const colors = ['#f59e0b', '#fb7185', '#38bdf8', '#34d399', '#a78bfa', '#facc15'];
    return Array.from({ length: 42 }, (_, i) => ({
      id: i,
      x0: rng() * width,
      y0: -180 - rng() * 520,
      speedY: 220 + rng() * 240,
      swayAmp: 28 + rng() * 44,
      swayFreq: 1.8 + rng() * 2.4,
      phase: rng() * Math.PI * 2,
      rotSpeed: (rng() > 0.5 ? 1 : -1) * (90 + rng() * 160),
      w: 14 + rng() * 14,
      h: 30 + rng() * 26,
      color: colors[i % colors.length]!,
    }));
  }, [width]);

  if (localFrame < 0 || localFrame >= durationFrames) return null;

  const titleOpacity = interpolate(
    localFrame,
    [8, 26, durationFrames * 0.44, durationFrames * 0.64],
    [0, 1, 1, 0],
    { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' },
  );
  const titleScale = interpolate(localFrame, [8, 28], [0.88, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
    easing: Easing.out(Easing.back(1.3)),
  });

  return (
    <AbsoluteFill style={{ pointerEvents: 'none' }}>
      <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`}>
        {FINISH_BURSTS.map((b, bIdx) => {
          const age = t - b.startSec;
          if (age < 0 || age > 2.3) return null;
          const p = Math.min(1, age / 1.45);
          const easeP = 1 - (1 - p) ** 3;
          const fade = age < 0.25 ? age / 0.25 : Math.max(0, 1 - (age - 0.85) / 1.45);
          const rays = Array.from({ length: b.rayCount }, (_, rIdx) => {
            const ang = (rIdx / b.rayCount) * Math.PI * 2 + bIdx * 0.3;
            const lenScale = 0.78 + ((rIdx * 37) % 10) * 0.03;
            const rInner = b.radius * easeP * 0.34 * lenScale;
            const rOuter = b.radius * easeP * lenScale;
            const droop = age * age * 22;
            const x1 = b.cx + Math.cos(ang) * rInner;
            const y1 = b.cy + Math.sin(ang) * rInner + droop * 0.4;
            const x2 = b.cx + Math.cos(ang) * rOuter;
            const y2 = b.cy + Math.sin(ang) * rOuter + droop;
            return { x1, y1, x2, y2 };
          });

          return (
            <g key={bIdx} opacity={fade * 0.92}>
              <circle
                cx={b.cx}
                cy={b.cy}
                r={b.radius * easeP * 0.65}
                fill={b.colorSub}
                fillOpacity={0.22 * (1 - p * 0.7)}
              />
              {rays.map((ray, rIdx) => (
                <g key={rIdx}>
                  <line
                    x1={ray.x1}
                    y1={ray.y1}
                    x2={ray.x2}
                    y2={ray.y2}
                    stroke={b.colorMain}
                    strokeWidth={7.5 * (1 - p * 0.45)}
                    strokeLinecap="round"
                    strokeOpacity={0.78}
                  />
                  <circle cx={ray.x2} cy={ray.y2} r={6.2 * (1 - p * 0.3)} fill={b.colorSub} />
                </g>
              ))}
            </g>
          );
        })}

        {ribbons.map((rb) => {
          const y = rb.y0 + t * rb.speedY;
          if (y < -60 || y > height + 60) return null;
          const x = rb.x0 + Math.sin(t * rb.swayFreq + rb.phase) * rb.swayAmp;
          const rot = (t * rb.rotSpeed + rb.phase * 57) % 360;
          return (
            <path
              key={rb.id}
              d={`M ${(-rb.w / 2).toFixed(1)} ${(-rb.h / 2).toFixed(1)} Q ${(rb.w * 0.4).toFixed(1)} 0 ${(-rb.w / 3).toFixed(1)} ${(rb.h / 2).toFixed(1)} L ${(rb.w / 2).toFixed(1)} ${(rb.h / 2).toFixed(1)} Q ${(-rb.w * 0.3).toFixed(1)} 0 ${(rb.w / 3).toFixed(1)} ${(-rb.h / 2).toFixed(1)} Z`}
              fill={rb.color}
              fillOpacity={0.86}
              transform={`translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${rot.toFixed(1)})`}
            />
          );
        })}
      </svg>

      <div
        style={{
          position: 'absolute',
          inset: 0,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          paddingBottom: 260,
          opacity: titleOpacity,
          transform: `scale(${titleScale.toFixed(3)})`,
        }}
      >
        <div
          style={{
            width: '100%',
            padding: '72px 40px',
            background:
              'radial-gradient(ellipse 52% 48% at 50% 50%, rgba(18, 38, 60, 0.44) 0%, rgba(18, 38, 60, 0.16) 45%, rgba(18, 38, 60, 0) 76%)',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
          }}
        >
          <div
            style={{
              fontFamily: FONT_CALLIGRAPHY,
              fontSize: 158,
              fontWeight: 500,
              letterSpacing: 22,
              textIndent: 22,
              color: '#fffef5',
              textShadow:
                '0 8px 34px rgba(15, 34, 52, 0.65), 0 0 36px rgba(251, 191, 36, 0.58)',
            }}
          >
            完成挑戰
          </div>
          <div
            style={{
              marginTop: 18,
              padding: '0 48px',
              textAlign: 'center',
              fontFamily: FONT_SERIF,
              fontSize: 48,
              fontWeight: 600,
              letterSpacing: 5,
              color: '#fef3c7',
              textShadow: '0 3px 14px rgba(15, 34, 52, 0.55)',
            }}
          >
            {eventTitle}
          </div>
        </div>
      </div>
    </AbsoluteFill>
  );
}

// ───────────────────────── 主疊層整合 ─────────────────────────

interface PaintedOverlaysProps {
  scene: RecapScene;
  adapted: AdaptedPaintedScene;
  timeline: PaintedTimeline;
  cameraTrack: readonly PaintedCameraFrame[];
  frame: number;
  fps: number;
  width: number;
  height: number;
  mapIndex?: MapWorldIndex | null;
  /** 樣片／地標示範模式：讓上方 HUD 里程、海拔與小地圖同步跟隨 3D 實際跟拍車手位置 */
  syncHudToTracking?: boolean;
  riderEvalOpts?: EvaluateMap3dRidersOptions;
}

export function PaintedOverlays({
  scene,
  adapted,
  timeline,
  cameraTrack,
  frame,
  fps,
  width,
  height,
  mapIndex = null,
  syncHudToTracking = false,
  riderEvalOpts,
}: PaintedOverlaysProps) {
  const clampedFrame = Math.max(0, Math.min(cameraTrack.length - 1, frame));
  const camPose = cameraTrack[clampedFrame]!;

  const introSeg = timeline.segments.find((s) => s.kind === 'intro')!;
  const rideSeg = timeline.segments.find((s) => s.kind === 'ride')!;
  const ascendSeg = timeline.segments.find((s) => s.kind === 'ascend')!;
  const finishSeg = timeline.segments.find((s) => s.kind === 'finish')!;

  const dateText = useMemo(() => formatEventDateTaiwan(scene.event.startsAt), [scene.event.startsAt]);

  // 上方坡度進度條：騎乘段柔和淡入，進入終點慶祝時柔和淡出
  const hudOpacity = interpolate(
    frame,
    [rideSeg.startFrame - 8, rideSeg.startFrame + 16, finishSeg.startFrame, finishSeg.startFrame + 18],
    [0, 1, 1, 0],
    { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' },
  );

  // 車手頭上標籤：騎乘段與升空前段呈現（遠景會自然隨相機距離縮小與淡出）
  const labelOpacity = interpolate(
    frame,
    [rideSeg.startFrame - 4, rideSeg.startFrame + 14, ascendSeg.endFrame - 18, ascendSeg.endFrame],
    [0, 1, 1, 0],
    { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' },
  );

  // 金色彗星軌跡小地圖：維持原本騎乘段與升空段柔和呈現
  const cometOpacity = interpolate(
    frame,
    [rideSeg.startFrame - 6, rideSeg.startFrame + 18, ascendSeg.endFrame - 10, ascendSeg.endFrame + 10],
    [0, 1, 1, 0],
    { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' },
  );

  const scheduledPlace = timeline.placeTitles.find(
    (p) => frame >= p.startFrame && frame <= p.endFrame,
  );

  const summitInfo = camPose.summitSpotlight;
  const landmark = syncHudToTracking && adapted.features.find(f => f.kind === 'landmark' && f.assetId && f.name &&
    Math.abs(f.distM - camPose.pelotonDistM) < 100);
  const activePlace = summitInfo
    ? undefined
    : scheduledPlace && landmark
      ? { ...scheduledPlace, name: landmark.name! }
      : scheduledPlace;
  const videoMs = camPose.clock.hudMs;

  const riders = useMemo(
    () => evaluateMap3dRidersAtVideoMs(adapted, timeline, videoMs, camPose.introRiderAlpha, riderEvalOpts),
    [adapted, timeline, videoMs, camPose.introRiderAlpha, riderEvalOpts],
  );
  // Labels follow the model, but watts (including missing/estimated data) follow the HUD.
  const sceneRiders = useMemo(() => (camPose.sceneRiders ?? camPose.trackingRiders)?.map((r, i) => ({
    ...r, powerW: riders[i]!.powerW, powerEstimated: riders[i]!.powerEstimated,
  })) ?? riders, [camPose.sceneRiders, camPose.trackingRiders, riders]);
  const syncHud = syncHudToTracking || Boolean(summitInfo);
  const hudRiders = syncHud && camPose.trackingRiders ? sceneRiders : riders;
  const hudElapsedMs = syncHud
    ? camPose.clock.sceneActivityMs - timeline.activityStartMs
    : timeline.activityTimeAtVideoMs(videoMs) - timeline.activityStartMs;
  const activeRiders = useMemo(
    () => hudRiders.filter((r) => r.active && r.opacity > 0.02),
    [hudRiders],
  );
  const isMountainRoute = useMemo(
    () => adapted.zones.some((z) => z.zone === 'mountain') && !adapted.zones.some((z) => z.zone === 'urban'),
    [adapted.zones],
  );
  const isAlpineRoute = useMemo(
    () => (adapted.maxElevationM ?? 0) >= PAINTED_ALPINE_ELEVATION_M,
    [adapted.maxElevationM],
  );
  const bubbleHeightAt = useMemo(
    () => makeCarvedHeightAt(makeHeightAt({ near: adapted.nearTerrain, mid: adapted.midTerrain, far: adapted.farTerrain }), adapted.route, !!mapIndex?.roads.length).carvedAt,
    [adapted, mapIndex],
  );
  const trafficVignettes = useMemo(
    () =>
      mapIndex?.roads.length && !isAlpineRoute
        ? buildShotVignettes(adapted, cameraTrack, fps, isMountainRoute, mapIndex, bubbleHeightAt)
        : [],
    [adapted, cameraTrack, fps, isMountainRoute, isAlpineRoute, mapIndex, bubbleHeightAt],
  );
  const trafficFrame = useMemo(() => {
    if (!camPose.clock.tracking || camPose.summitSpotlight || camPose.clock.cloud > 0.1 || (camPose.overview ?? 0) > 0.1) return null;
    const activePts = sceneRiders
      .filter((r) => r.active && r.opacity > 0.05)
      .map((r) => ({ x: r.worldX, z: r.worldZ }));
    const sub = sceneRiders.find((r) => r.id === camPose.subjectId) ?? sceneRiders.find((r) => r.active);
    return evaluateVignettesAtFrame(
      trafficVignettes,
      adapted,
      bubbleHeightAt,
      clampedFrame,
      fps,
      activePts,
      {
        mapIndex,
        cameraPos: camPose.position,
        subjectPos: sub ? [sub.worldX, sub.worldY + 2, sub.worldZ] : null,
      },
    );
  }, [camPose, sceneRiders, trafficVignettes, adapted, bubbleHeightAt, clampedFrame, fps, mapIndex]);
  const hero = trafficFrame?.vehicles.find(v => v.isHero);
  const obstacle = hero && measureVehicleScreenBounds(camPose, hero.x, hero.y, hero.z, hero.rotY, hero.kind, hero.visualScale);
  const isSoloSummit = Boolean(summitInfo && summitInfo.riders.length === 1);
  const placedRiderLabels = useMemo(
    () =>
      computePlacedRiderLabels(
        sceneRiders,
        camPose,
        width,
        height,
        landmark || isSoloSummit ? 0 : labelOpacity,
        obstacle,
      ).filter((label) => !activePlace || label.box.y0 > 560),
    [sceneRiders, camPose, width, height, labelOpacity, landmark, isSoloSummit, activePlace, obstacle],
  );
  const worshipLabels = useMemo(
    () =>
      layoutWorshipPlaceLabels(adapted, camPose, {
        width,
        height,
        globalOpacity: labelOpacity,
        hasActivePlaceTitle: Boolean(activePlace),
        riderLabelBoxes: placedRiderLabels.map((l) => l.box),
        activeRiderPositions: sceneRiders.filter(r => r.active && r.opacity > 0.02),
      }),
    [adapted, camPose, width, height, labelOpacity, activePlace, placedRiderLabels, sceneRiders],
  );

  const activeTrafficBubble = useMemo(() => {
    const bubble = trafficFrame?.bubble;
    if (!bubble || bubble.opacity < 0.05) return null;
    const pt = projectToScreen(camPose, bubble.worldPos, width, height);
    if (pt.depth <= 0 || pt.x < 70 || pt.x > width - 70 || pt.y < 260 || pt.y > height - 220) return null;
    // 避開所有車手標籤框（優先向上平移避讓，避免誤把跟車字泡藏掉）
    const bx = clamp(pt.x, 140, width - 140);
    let by = clamp(pt.y, 310, height - 240);
    for (let shift = 0; shift < 3; shift++) {
      const overlapsLabel = placedRiderLabels.some((lbl) => {
        const box = lbl.box;
        return bx + 115 > box.x0 && bx - 115 < box.x1 && by + 20 > box.y0 && by - 76 < box.y1;
      });
      if (!overlapsLabel) break;
      by = Math.max(300, by - 76);
    }
    return { text: bubble.text, x: bx, y: by, opacity: bubble.opacity };
  }, [camPose, trafficFrame, width, height, placedRiderLabels]);

  return (
    <AbsoluteFill style={{ pointerEvents: 'none' }}>
      {frame < introSeg.endFrame && (
        <IntroTitleOverlay
          title={scene.event.title}
          dateText={dateText}
          riderCount={scene.riders.length}
          frame={frame - introSeg.startFrame}
          durationFrames={introSeg.durationFrames}
        />
      )}

      <WorshipPlaceLabelsOverlay labels={worshipLabels} />

      {activeTrafficBubble && (
        <div
          style={{
            position: 'absolute',
            left: activeTrafficBubble.x,
            top: activeTrafficBubble.y,
            transform: 'translate(-50%, -100%)',
            opacity: activeTrafficBubble.opacity,
            background: '#fffdf2',
            border: '4px solid #1f2e3d',
            borderRadius: 24,
            padding: '10px 24px',
            fontFamily: FONT_SANS,
            fontSize: 38,
            lineHeight: 1.15,
            fontWeight: 900,
            color: '#1b2836',
            boxShadow: '0 6px 18px rgba(24, 38, 54, 0.28)',
            whiteSpace: 'nowrap',
          }}
        >
          {activeTrafficBubble.text}
          <div
            style={{
              position: 'absolute',
              left: '50%',
              bottom: -12,
              width: 18,
              height: 18,
              background: '#fffdf2',
              borderRight: '4px solid #1f2e3d',
              borderBottom: '4px solid #1f2e3d',
              transform: 'translateX(-50%) rotate(45deg)',
            }}
          />
        </div>
      )}

      <RiderHeadLabelsOverlay projected={placedRiderLabels} />

      {camPose.clock.cloud > 0 && (
        <AbsoluteFill style={{
          opacity: camPose.clock.cloud,
          background: 'radial-gradient(ellipse at 25% 70%, #fffaf0 10%, #e7f2f5 55%, #bed9eb)',
        }} />
      )}

      <TopElevationProgressBar
        elapsedMs={hudElapsedMs}
        title={scene.event.title}
        adapted={adapted}
        riders={hudRiders}
        opacity={hudOpacity}
        focusRiderId={summitInfo ? camPose.subjectId : null}
      />

      {summitInfo && (
        <SummitSpotlightCard
          info={summitInfo}
          frame={clampedFrame}
          activityStartMs={timeline.activityStartMs}
          cloud={camPose.clock.cloud}
        />
      )}

      <CometRouteMaskOverlay
        adapted={adapted}
        activeRiders={activeRiders}
        pelotonDistM={camPose.pelotonDistM}
        frame={clampedFrame}
        opacity={cometOpacity}
      />

      <PlaceTitleOverlay activePlace={activePlace} frame={frame} />

      {frame >= finishSeg.startFrame && frame < finishSeg.endFrame && (
        <AbsoluteFill style={{ opacity: 1 - clamp(((camPose.overview ?? 0) - 0.5) / 0.3, 0, 1) }}>
          <FinishCelebrationOverlay
            eventTitle={scene.event.title}
            localFrame={frame - finishSeg.startFrame}
            durationFrames={finishSeg.durationFrames}
            fps={fps}
            width={width}
            height={height}
          />
        </AbsoluteFill>
      )}
      {(camPose.overview ?? 0) > 0.5 && (
        <OverviewRoute adapted={adapted} pose={camPose} width={width} height={height} riderEvalOpts={riderEvalOpts} />
      )}
    </AbsoluteFill>
  );
}

/** Trace the projected road as it shrinks below a pixel. Keep free-ride gaps separate. */
function OverviewRoute({ adapted, pose, width, height, riderEvalOpts }: {
  adapted: AdaptedPaintedScene;
  pose: PaintedCameraFrame;
  width: number;
  height: number;
  riderEvalOpts?: EvaluateMap3dRidersOptions;
}) {
  const paths = useMemo(() => {
    const trails = riderEvalOpts?.localTrailsById;
    const heightAt = riderEvalOpts?.heightAt;
    if (!trails?.size || !heightAt) return [adapted.route];
    return [...trails.values()].flatMap(t => t.segments.map(seg =>
      seg.map(p => ({ x: p.x, z: p.z, y: heightAt(p.x, p.z) }))));
  }, [adapted, riderEvalOpts]);
  const opacity = clamp(((pose.overview ?? 0) - 0.5) / 0.3, 0, 1);
  return (
    <svg width={width} height={height} style={{ position: 'absolute', inset: 0, opacity }}>
      {paths.map((path, i) => {
        const points = path.map(p => projectToScreen(pose, [p.x, p.y, p.z], width, height));
        if (!points.length) return null;
        const d = 'M' + points.map(p => p.x.toFixed(1) + ',' + p.y.toFixed(1)).join('L');
        return (
          <g key={i} strokeLinecap="round" strokeLinejoin="round" fill="none">
            <path d={d} stroke="#254959" strokeWidth={19} opacity={0.78} />
            <path d={d} stroke="#ffe38b" strokeWidth={10} />
            {[points[0]!, points.at(-1)!].map((p, j) => (
              <circle key={j} cx={p.x} cy={p.y} r={18} fill={j ? '#e36448' : '#289965'} stroke="#fff8e0" strokeWidth={6} />
            ))}
          </g>
        );
      })}
      <g transform={`translate(${width - 94} 110) rotate(${(pose.yaw - Math.PI) * 180 / Math.PI})`} fill="#fff9e4">
        <circle r={62} fill="#254959" opacity={0.76} />
        <text textAnchor="middle" y={-12} fontFamily={FONT_SERIF} fontWeight={700} fontSize={36}>N</text>
        <path d="M0 -4 L22 40 L0 29 L-22 40 Z" />
      </g>
    </svg>
  );
}
