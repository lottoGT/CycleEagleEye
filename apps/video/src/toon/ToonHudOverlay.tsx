/**
 * 柔和手繪水彩風 2D HUD 疊層（T-20261125-09）：
 * - 移除厚重黑邊與生硬卡通陰影，改用溫潤半透明紙感／玻璃卡片融入動畫風景；
 * - 上方顯示路線、天氣、平滑海拔與坡度，以及持續累加的里程與爬升；
 * - 左下顯示 5 位車手列表與鏡頭跟拍集團／異常狀態（異常者不再切鏡頭，但光點照常保留）；
 * - 右下角彗星小地圖：繪出 2 km 爬坡軌跡、金色光點＋彗星尾巴，並標示所有已入段車手（包含搭車者光點）。
 */
import { useMemo } from 'react';
import { AbsoluteFill } from 'remotion';
import { computeDirectorCameraTrack } from './cameraDirector.js';
import { computeRiderPoses, FULL_PROTOTYPE_FRAMES, sampleRouteAtDistance } from './routeMath.js';
import type { ToonFixture, ToonRoutePoint, ToonWeather } from './types.js';
import { getWeatherPalette } from './weatherMath.js';

const FONT = "system-ui, -apple-system, 'PingFang TC', 'Noto Sans TC', sans-serif";

interface ProjectedPoint {
  x: number;
  y: number;
  distM: number;
}

function projectRouteToBox(
  route: readonly ToonRoutePoint[],
  boxSize: number,
  pad: number,
): { points: ProjectedPoint[]; toSvg: (wx: number, wz: number) => { x: number; y: number } } {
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
  const usable = boxSize - pad * 2;
  const scale = usable / Math.max(spanX, spanZ);
  const offsetX = pad + (usable - spanX * scale) / 2;
  const offsetY = pad + (usable - spanZ * scale) / 2;

  const toSvg = (wx: number, wz: number) => ({
    x: offsetX + (wx - minX) * scale,
    y: offsetY + (wz - minZ) * scale,
  });

  const points = route.map((p) => ({
    ...toSvg(p.x, p.z),
    distM: p.segmentDistM,
  }));

  return { points, toSvg };
}

function pointsToSvgPath(pts: ReadonlyArray<{ x: number; y: number }>): string {
  if (pts.length === 0) return '';
  return pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
}

function CometMinimap({
  fixture,
  frame,
  fps,
  excludedIds,
}: {
  fixture: ToonFixture;
  frame: number;
  fps: number;
  excludedIds: readonly string[];
}) {
  const size = 248;
  const pad = 30;
  const riders = useMemo(
    () => computeRiderPoses(frame, fixture.route, FULL_PROTOTYPE_FRAMES, fps),
    [frame, fixture.route, fps],
  );
  const lead = riders[0]!;
  const proj = useMemo(() => projectRouteToBox(fixture.route, size, pad), [fixture.route]);
  const fullPath = useMemo(() => pointsToSvgPath(proj.points), [proj.points]);

  const leadDistM = lead.sample.segmentDistM;
  const traversedPts = useMemo(() => {
    const pts: Array<{ x: number; y: number }> = [];
    for (const p of proj.points) {
      if (p.distM <= leadDistM) pts.push({ x: p.x, y: p.y });
    }
    pts.push(proj.toSvg(lead.sample.x, lead.sample.z));
    return pts;
  }, [proj, leadDistM, lead.sample.x, lead.sample.z]);

  const cometSegments = useMemo(() => {
    const tailLenM = 300;
    const steps = 16;
    const segs: Array<{ x1: number; y1: number; x2: number; y2: number; t: number }> = [];
    const pts: Array<{ x: number; y: number }> = [];
    for (let i = 0; i <= steps; i++) {
      const frac = i / steps;
      const d = Math.max(0, leadDistM - tailLenM * (1 - frac));
      const s = sampleRouteAtDistance(fixture.route, d, 12);
      pts.push(proj.toSvg(s.x, s.z));
    }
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
  }, [fixture.route, leadDistM, proj]);

  const headSvg = proj.toSvg(lead.sample.x, lead.sample.z);
  const pulseR = 13 + Math.sin(frame * 0.24) * 2.2;

  return (
    <div
      style={{
        position: 'absolute',
        right: 40,
        bottom: 58,
        width: size,
        height: size + 36,
        borderRadius: 22,
        background: 'rgba(20, 36, 52, 0.72)',
        border: '1.5px solid rgba(255, 255, 255, 0.28)',
        boxShadow: '0 10px 28px rgba(15, 32, 48, 0.28)',
        overflow: 'hidden',
        fontFamily: FONT,
      }}
    >
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <defs>
          <radialGradient id="comet-head-glow" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#ffffff" stopOpacity="1" />
            <stop offset="35%" stopColor="#fef08a" stopOpacity="0.92" />
            <stop offset="72%" stopColor="#f59e0b" stopOpacity="0.4" />
            <stop offset="100%" stopColor="#f59e0b" stopOpacity="0" />
          </radialGradient>
        </defs>

        <path
          d={fullPath}
          fill="none"
          stroke="rgba(219, 238, 252, 0.34)"
          strokeWidth={5.5}
          strokeLinecap="round"
          strokeLinejoin="round"
        />

        <path
          d={pointsToSvgPath(traversedPts)}
          fill="none"
          stroke="#f59e0b"
          strokeOpacity={0.7}
          strokeWidth={4.5}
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
              stroke="#fbbf24"
              strokeOpacity={seg.t * 0.42}
              strokeWidth={3.5 + seg.t * 9}
              strokeLinecap="round"
            />
            <line
              x1={seg.x1}
              y1={seg.y1}
              x2={seg.x2}
              y2={seg.y2}
              stroke="#fef3c7"
              strokeOpacity={seg.t * 0.9}
              strokeWidth={1.8 + seg.t * 4}
              strokeLinecap="round"
            />
          </g>
        ))}

        {/* 其他車手位置光點（含落後正常者與已進入路段的異常搭車者，其光點照常存在） */}
        {riders.slice(1).map((r) => {
          const pt = proj.toSvg(r.sample.x, r.sample.z);
          const isExcluded = excludedIds.includes(r.id);
          return (
            <g key={r.id} opacity={r.onSegment ? 1 : 0.45}>
              <circle
                cx={pt.x}
                cy={pt.y}
                r={isExcluded ? 6.5 : 5.2}
                fill={r.color}
                stroke="#ffffff"
                strokeOpacity={0.85}
                strokeWidth={1.8}
              />
            </g>
          );
        })}

        {/* 主集團金色彗星光點 */}
        <circle cx={headSvg.x} cy={headSvg.y} r={pulseR + 7} fill="url(#comet-head-glow)" />
        <circle cx={headSvg.x} cy={headSvg.y} r={7.2} fill="#fef08a" stroke="#f59e0b" strokeWidth={2} />
        <circle cx={headSvg.x} cy={headSvg.y} r={3.4} fill="#ffffff" />
      </svg>

      <div
        style={{
          height: 36,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '0 16px',
          borderTop: '1px solid rgba(255, 255, 255, 0.16)',
          color: '#e8f4fc',
          fontSize: 17,
          fontWeight: 600,
          letterSpacing: 0.8,
        }}
      >
        <span>陽明山段</span>
        <span style={{ color: '#fde68a', fontVariantNumeric: 'tabular-nums' }}>
          {(fixture.meta.segmentLengthM / 1000).toFixed(1)} km
        </span>
      </div>
    </div>
  );
}

interface ToonHudOverlayProps {
  fixture: ToonFixture;
  frame: number;
  fps: number;
  weather: ToonWeather;
}

export function ToonHudOverlay({ fixture, frame, fps, weather }: ToonHudOverlayProps) {
  const palette = getWeatherPalette(weather);
  const riders = useMemo(
    () => computeRiderPoses(frame, fixture.route, FULL_PROTOTYPE_FRAMES, fps),
    [frame, fixture.route, fps],
  );
  const cameraTrack = useMemo(
    () => computeDirectorCameraTrack(FULL_PROTOTYPE_FRAMES, fixture.route, fixture.terrain, fps),
    [fixture, fps],
  );
  const camFrame = cameraTrack[Math.max(0, Math.min(cameraTrack.length - 1, frame))]!;
  const lead = riders[0]!;
  const distKm = (lead.sample.totalDistM / 1000).toFixed(2);
  const gainM = Math.round(lead.sample.totalGainM);
  const eleM = Math.round(lead.sample.eleM);
  const grade = Math.max(0, lead.sample.gradePct).toFixed(1);

  return (
    <AbsoluteFill style={{ pointerEvents: 'none', fontFamily: FONT }}>
      {/* 上方柔和紙感主資訊條 */}
      <div
        style={{
          position: 'absolute',
          top: 50,
          left: 40,
          right: 40,
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 10,
              padding: '9px 20px',
              borderRadius: 999,
              background: 'rgba(253, 251, 244, 0.86)',
              border: '1.5px solid rgba(44, 72, 92, 0.18)',
              boxShadow: '0 6px 20px rgba(18, 42, 64, 0.14)',
              color: '#1e3446',
              fontSize: 26,
              fontWeight: 700,
            }}
          >
            <span>陽明山爬坡</span>
            <span style={{ opacity: 0.35 }}>·</span>
            <span style={{ color: '#2563eb' }}>{palette.label}</span>
          </div>

          <div
            style={{
              padding: '9px 18px',
              borderRadius: 999,
              background: 'rgba(20, 36, 52, 0.68)',
              border: '1.5px solid rgba(255, 255, 255, 0.24)',
              boxShadow: '0 6px 18px rgba(15, 32, 48, 0.18)',
              color: '#f4f8fc',
              fontSize: 22,
              fontWeight: 600,
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            海拔 {eleM} m · 坡度 {grade}%
          </div>
        </div>

        <div style={{ display: 'flex', gap: 14 }}>
          <div
            style={{
              flex: 1,
              padding: '14px 24px',
              borderRadius: 20,
              background: 'rgba(253, 252, 247, 0.85)',
              border: '1.5px solid rgba(44, 72, 92, 0.16)',
              boxShadow: '0 8px 22px rgba(18, 42, 64, 0.14)',
              display: 'flex',
              alignItems: 'baseline',
              justifyContent: 'space-between',
            }}
          >
            <span style={{ fontSize: 24, fontWeight: 700, color: '#4c657a', letterSpacing: 1.5 }}>里程</span>
            <span style={{ fontSize: 52, fontWeight: 800, color: '#1b3144', fontVariantNumeric: 'tabular-nums' }}>
              {distKm}
              <span style={{ fontSize: 24, fontWeight: 700, marginLeft: 6, color: '#2563eb' }}>km</span>
            </span>
          </div>

          <div
            style={{
              flex: 1,
              padding: '14px 24px',
              borderRadius: 20,
              background: 'rgba(253, 252, 247, 0.85)',
              border: '1.5px solid rgba(44, 72, 92, 0.16)',
              boxShadow: '0 8px 22px rgba(18, 42, 64, 0.14)',
              display: 'flex',
              alignItems: 'baseline',
              justifyContent: 'space-between',
            }}
          >
            <span style={{ fontSize: 24, fontWeight: 700, color: '#4c657a', letterSpacing: 1.5 }}>爬升</span>
            <span style={{ fontSize: 52, fontWeight: 800, color: '#1b3144', fontVariantNumeric: 'tabular-nums' }}>
              +{gainM}
              <span style={{ fontSize: 24, fontWeight: 700, marginLeft: 6, color: '#d97706' }}>m</span>
            </span>
          </div>
        </div>
      </div>

      {/* 左下 5 位車手與集團取景／異常狀態面板 */}
      <div
        style={{
          position: 'absolute',
          left: 40,
          bottom: 58,
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
          padding: '14px 18px',
          borderRadius: 20,
          background: 'rgba(20, 36, 52, 0.70)',
          border: '1.5px solid rgba(255, 255, 255, 0.24)',
          boxShadow: '0 10px 24px rgba(15, 32, 48, 0.24)',
        }}
      >
        {riders.map((r) => {
          const inGroup = camFrame.activeGroupIds.includes(r.id);
          const isExcluded = camFrame.excludedRiderIds.includes(r.id);
          return (
            <div
              key={r.id}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                color: isExcluded ? 'rgba(226, 232, 240, 0.6)' : '#f4f8fc',
                fontSize: 21,
                fontWeight: 600,
              }}
            >
              <span
                style={{
                  width: 18,
                  height: 18,
                  borderRadius: 9,
                  background: r.color,
                  border: '2px solid rgba(255, 255, 255, 0.85)',
                }}
              />
              <span>{r.name}</span>
              {inGroup && (
                <span
                  style={{
                    fontSize: 14,
                    fontWeight: 700,
                    color: '#1e3a5f',
                    background: 'rgba(253, 230, 138, 0.92)',
                    padding: '2px 7px',
                    borderRadius: 999,
                  }}
                >
                  主集團
                </span>
              )}
              {!inGroup && !isExcluded && (
                <span style={{ fontSize: 14, color: '#bae6fd', opacity: 0.85 }}>跟進中</span>
              )}
              {isExcluded && (
                <span
                  style={{
                    fontSize: 13,
                    fontWeight: 700,
                    color: '#fecdd3',
                    background: 'rgba(159, 18, 57, 0.55)',
                    padding: '2px 7px',
                    borderRadius: 999,
                  }}
                >
                  速異·不切鏡
                </span>
              )}
            </div>
          );
        })}
      </div>

      {/* 右下彗星小地圖 */}
      <CometMinimap fixture={fixture} frame={frame} fps={fps} excludedIds={camFrame.excludedRiderIds} />
    </AbsoluteFill>
  );
}
