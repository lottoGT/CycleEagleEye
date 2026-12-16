import { memo, useMemo, useRef, type CSSProperties, type PointerEvent } from 'react';
import type { RoutePoint } from '@cgel/shared';
import { gradeColor } from './gradeColors.js';
import { mapPalette } from '../../mapPalette.js';

export interface ProfileRiderMarker {
  id: string;
  name?: string;
  color: string;
  distM: number;
  focused?: boolean;
  online?: boolean;
}

interface Props {
  points: readonly RoutePoint[];
  currentDistM?: number | null;
  /** 點擊或拖動剖面時跳到該里程 */
  onSeek?: (distM: number) => void;
  /** 觀戰室選填：多位車手在剖面上的位置點（關注的車手放大） */
  riders?: readonly ProfileRiderMarker[];
  /** 觀戰室選填：點擊車手圓點時切換關注 */
  onPickRider?: (riderId: string) => void;
  /** 觀戰室選填：外層額外樣式 class */
  className?: string;
}

const W = 1000;
const H = 120;
const PAD_TOP = 8;
const PAD_BOTTOM = 4;

/** 在有海拔的點列中線性內插指定里程的海拔 */
function elevationAtDist(withEle: readonly (RoutePoint & { eleM: number })[], distM: number): number {
  if (withEle.length === 0) return 0;
  if (distM <= withEle[0]!.distM) return withEle[0]!.eleM;
  const last = withEle.at(-1)!;
  if (distM >= last.distM) return last.eleM;
  let lo = 0;
  let hi = withEle.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (withEle[mid]!.distM <= distM) lo = mid;
    else hi = mid;
  }
  const a = withEle[lo]!;
  const b = withEle[hi]!;
  const span = b.distM - a.distM;
  if (span <= 0) return a.eleM;
  return a.eleM + ((distM - a.distM) / span) * (b.eleM - a.eleM);
}

/** 剖面取樣到最多約 500 段，並用各段坡度上色 */
function buildProfile(points: readonly RoutePoint[]) {
  const withEle = points.filter((p): p is RoutePoint & { eleM: number } => p.eleM !== null);
  if (withEle.length < 2) return null;
  const total = withEle.at(-1)!.distM - withEle[0]!.distM || 1;
  const start = withEle[0]!.distM;
  let min = Infinity;
  let max = -Infinity;
  for (const p of withEle) {
    if (p.eleM < min) min = p.eleM;
    if (p.eleM > max) max = p.eleM;
  }
  const span = Math.max(50, max - min);
  const x = (d: number) => ((d - start) / total) * W;
  const y = (e: number) => PAD_TOP + (1 - (e - min) / span) * (H - PAD_TOP - PAD_BOTTOM);
  const step = Math.max(1, Math.floor(withEle.length / 500));
  const sampled: (RoutePoint & { eleM: number })[] = [];
  for (let i = 0; i < withEle.length; i += step) sampled.push(withEle[i]!);
  if (sampled.at(-1) !== withEle.at(-1)) sampled.push(withEle.at(-1)!);

  // 色帶：每段約全長的 1/250（至少 100 m），以該段實際的平均坡度上色，
  // 不用逐點坡度，否則 SRTM 雜訊會變成細碎的條紋
  const bandM = Math.max(100, total / 250);
  const bands: { d: string; color: string }[] = [];
  let a = sampled[0]!;
  let poly = [a];
  for (let i = 1; i < sampled.length; i++) {
    const p = sampled[i]!;
    poly.push(p);
    if (p.distM - a.distM >= bandM || i === sampled.length - 1) {
      const avgGrade = ((p.eleM - a.eleM) / Math.max(1, p.distM - a.distM)) * 100;
      const top = poly.map((q) => `L${x(q.distM).toFixed(1)},${y(q.eleM).toFixed(1)}`).join(' ');
      bands.push({
        d: `M${x(a.distM).toFixed(1)},${H} ${top} L${x(p.distM).toFixed(1)},${H} Z`,
        color: gradeColor(avgGrade),
      });
      a = p;
      poly = [p];
    }
  }
  const line = sampled.map((p, i) => `${i ? 'L' : 'M'}${x(p.distM).toFixed(1)},${y(p.eleM).toFixed(1)}`).join(' ');
  return { bands, line, x, y, start, total, min, max, withEle };
}

/** 地形色帶與輪廓線只隨路線改變，獨立 memo 避免每秒定位重繪 250 個 path */
const ProfilePaths = memo(function ProfilePaths({
  bands,
  line,
}: {
  bands: readonly { d: string; color: string }[];
  line: string;
}) {
  return (
    <>
      {bands.map((b, i) => (
        <path key={i} d={b.d} fill={b.color} fillOpacity={0.45} />
      ))}
      <path d={line} fill="none" stroke={mapPalette().profileLine} strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
    </>
  );
});

export const ElevationProfile = memo(function ElevationProfile({
  points,
  currentDistM,
  onSeek,
  riders,
  onPickRider,
  className,
}: Props) {
  const profile = useMemo(() => buildProfile(points), [points]);
  const svgRef = useRef<SVGSVGElement>(null);
  const dragging = useRef(false);
  const rootClass = className ? `ge-profile ${className}` : 'ge-profile';

  if (!profile) {
    if (riders && points.length >= 2) {
      const start = points[0]!.distM;
      const total = Math.max(1, points.at(-1)!.distM - start);
      return (
        <div className={`${rootClass} ge-profile-flat`}>
          <div className="ge-profile-flat-line" aria-hidden="true" />
          <RiderDotsLayer
            riders={riders}
            onPickRider={onPickRider}
            coordOf={(d) => ({
              xPct: Math.min(100, Math.max(0, ((d - start) / total) * 100)),
              yPct: 55,
            })}
          />
        </div>
      );
    }
    return <div className={`${rootClass} ge-profile-empty`}>這條路線沒有海拔資料</div>;
  }

  const seekFromEvent = (e: PointerEvent<SVGSVGElement>) => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect || !onSeek) return;
    const t = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    onSeek(profile.start + t * profile.total);
  };

  const hasSingleCursor = !riders && typeof currentDistM === 'number';
  const clampedCur = hasSingleCursor
    ? Math.min(profile.start + profile.total, Math.max(profile.start, currentDistM))
    : profile.start;
  const cx = profile.x(clampedCur);
  const curEle = hasSingleCursor ? elevationAtDist(profile.withEle, clampedCur) : profile.min;
  const interactive = Boolean(onSeek);

  return (
    <div className={rootClass}>
      <span className="ge-profile-max">{Math.round(profile.max)} m</span>
      <span className="ge-profile-min">{Math.round(profile.min)} m</span>
      <svg
        ref={svgRef}
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        role={interactive ? 'slider' : 'img'}
        aria-label={interactive ? '海拔剖面，點擊跳到該位置' : '路線海拔剖面'}
        aria-valuemin={interactive ? 0 : undefined}
        aria-valuemax={interactive ? Math.round(profile.total) : undefined}
        aria-valuenow={interactive ? Math.round(clampedCur - profile.start) : undefined}
        onPointerDown={
          interactive
            ? (e) => {
                dragging.current = true;
                e.currentTarget.setPointerCapture(e.pointerId);
                seekFromEvent(e);
              }
            : undefined
        }
        onPointerMove={interactive ? (e) => dragging.current && seekFromEvent(e) : undefined}
        onPointerUp={interactive ? () => (dragging.current = false) : undefined}
        onPointerCancel={interactive ? () => (dragging.current = false) : undefined}
      >
        <ProfilePaths bands={profile.bands} line={profile.line} />
        {hasSingleCursor ? (
          <>
            <line x1={cx} x2={cx} y1={0} y2={H} stroke={mapPalette().accent} strokeWidth={2} vectorEffect="non-scaling-stroke" />
            <circle
              cx={cx}
              cy={profile.y(curEle)}
              r={4}
              fill={mapPalette().accent}
              stroke={mapPalette().accentEdge}
              strokeWidth={1.5}
              vectorEffect="non-scaling-stroke"
            />
          </>
        ) : null}
      </svg>

      {riders ? (
        <RiderDotsLayer
          riders={riders}
          onPickRider={onPickRider}
          coordOf={(d) => {
            const clamped = Math.min(profile.start + profile.total, Math.max(profile.start, d));
            const ele = elevationAtDist(profile.withEle, clamped);
            return {
              xPct: (profile.x(clamped) / W) * 100,
              yPct: (profile.y(ele) / H) * 100,
            };
          }}
        />
      ) : null}
    </div>
  );
});

function RiderDotsLayer({
  riders,
  onPickRider,
  coordOf,
}: {
  riders: readonly ProfileRiderMarker[];
  onPickRider?: (riderId: string) => void;
  coordOf: (distM: number) => { xPct: number; yPct: number };
}) {
  return (
    <div className="ge-profile-riders">
      {riders.map((r) => {
        const { xPct, yPct } = coordOf(r.distM);
        const style = {
          left: `${xPct.toFixed(2)}%`,
          top: `${yPct.toFixed(2)}%`,
          '--ge-rider-color': r.color,
        } as CSSProperties;
        if (onPickRider) {
          return (
            <button
              key={r.id}
              type="button"
              className="ge-profile-rider"
              style={style}
              data-focused={r.focused ? 'true' : undefined}
              data-online={r.online === false ? 'false' : 'true'}
              aria-label={r.name ? `關注 ${r.name}` : '關注車手'}
              title={r.name}
              onClick={() => onPickRider(r.id)}
            >
              {r.focused && r.name ? <span className="ge-profile-rider-tag">{r.name}</span> : null}
            </button>
          );
        }
        return (
          <span
            key={r.id}
            className="ge-profile-rider"
            style={style}
            data-focused={r.focused ? 'true' : undefined}
            data-online={r.online === false ? 'false' : 'true'}
            title={r.name}
          >
            {r.focused && r.name ? <span className="ge-profile-rider-tag">{r.name}</span> : null}
          </span>
        );
      })}
    </div>
  );
}
