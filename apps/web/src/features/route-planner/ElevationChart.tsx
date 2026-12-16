/**
 * 海拔剖面圖（SVG）。滑過或觸控時回報對應的路線點，讓地圖顯示位置。
 * 單一系列：不需要圖例，標題就是名稱。
 */
import { useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import type { RoutePoint } from '@cgel/shared';

const HEIGHT = 150;
const PAD = { top: 10, right: 10, bottom: 22, left: 44 };

function niceStep(range: number, target: number): number {
  const raw = range / target;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const n = raw / mag;
  return (n >= 5 ? 10 : n >= 2 ? 5 : n >= 1 ? 2 : 1) * mag;
}

/** 二分搜尋最接近 distM 的點 */
function nearestIndex(points: readonly RoutePoint[], distM: number): number {
  let lo = 0;
  let hi = points.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if ((points[mid] as RoutePoint).distM < distM) lo = mid;
    else hi = mid;
  }
  const a = points[lo] as RoutePoint;
  const b = points[hi] as RoutePoint;
  return distM - a.distM <= b.distM - distM ? lo : hi;
}

export function ElevationChart({
  points,
  onHover,
}: {
  points: readonly RoutePoint[];
  onHover: (point: RoutePoint | null) => void;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(320);
  const [hover, setHover] = useState<number | null>(null);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => entry && setWidth(Math.max(200, entry.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const withEle = useMemo(() => points.filter((p) => p.eleM != null), [points]);
  const geo = useMemo(() => {
    const last = points[points.length - 1];
    if (!last || withEle.length < 2) return null;
    const total = Math.max(1, last.distM);
    let min = Infinity;
    let max = -Infinity;
    for (const p of withEle) {
      min = Math.min(min, p.eleM as number);
      max = Math.max(max, p.eleM as number);
    }
    // 至少 50 m 的範圍，平路才不會被放大成山
    const span = Math.max(50, max - min);
    const yStep = niceStep(span, 3);
    // 整條都在海平面以上時，軸線不往負的方向延伸
    const yMinRaw = Math.floor((min - span * 0.05) / yStep) * yStep;
    const yMin = min >= 0 ? Math.max(0, yMinRaw) : yMinRaw;
    const yMax = Math.ceil((max + span * 0.05) / yStep) * yStep;
    const iw = width - PAD.left - PAD.right;
    const ih = HEIGHT - PAD.top - PAD.bottom;
    const x = (d: number) => PAD.left + (d / total) * iw;
    const y = (e: number) => PAD.top + (1 - (e - yMin) / (yMax - yMin)) * ih;

    // 依像素抽樣：每個像素欄保留最高與最低點，形狀不失真
    const cols = new Map<number, RoutePoint[]>();
    for (const p of withEle) {
      const c = Math.round(x(p.distM));
      const arr = cols.get(c);
      if (!arr) cols.set(c, [p]);
      else if (arr.length < 2) arr.push(p);
      else {
        const [lo, hi] = arr as [RoutePoint, RoutePoint];
        if ((p.eleM as number) < (lo.eleM as number)) arr[0] = p;
        else if ((p.eleM as number) > (hi.eleM as number)) arr[1] = p;
      }
    }
    const sampled = [...cols.values()].flat().sort((a, b) => a.distM - b.distM);
    const line = sampled.map((p, i) => `${i ? 'L' : 'M'}${x(p.distM).toFixed(1)},${y(p.eleM as number).toFixed(1)}`).join('');
    const first = sampled[0] as RoutePoint;
    const lastS = sampled[sampled.length - 1] as RoutePoint;
    const area = `${line}L${x(lastS.distM).toFixed(1)},${PAD.top + ih}L${x(first.distM).toFixed(1)},${PAD.top + ih}Z`;

    const yTicks: number[] = [];
    for (let v = yMin; v <= yMax + 1e-6; v += yStep) yTicks.push(v);
    const xStepKm = niceStep(total / 1000, Math.max(2, Math.floor(iw / 70)));
    const xTicks: number[] = [];
    for (let v = 0; v <= total / 1000 + 1e-6; v += xStepKm) xTicks.push(v);
    return { total, x, y, line, area, yTicks, xTicks, ih, iw };
  }, [points, withEle, width]);

  if (!geo) {
    return <p className="rp-chart-empty">這條路線沒有海拔資料</p>;
  }

  const hovered = hover == null ? null : (points[hover] ?? null);

  const move = (e: PointerEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - rect.left;
    if (px < PAD.left - 4 || px > width - PAD.right + 4) return leave();
    const d = ((px - PAD.left) / geo.iw) * geo.total;
    const idx = nearestIndex(points, Math.max(0, Math.min(geo.total, d)));
    setHover(idx);
    onHover(points[idx] ?? null);
  };
  const leave = () => {
    setHover(null);
    onHover(null);
  };

  const hx = hovered ? geo.x(hovered.distM) : 0;
  const tipLeft = Math.min(Math.max(hx - 70, 0), width - 140);

  return (
    <div className="rp-chart" ref={wrapRef}>
      <svg
        width={width}
        height={HEIGHT}
        role="img"
        aria-label="海拔剖面圖"
        onPointerMove={move}
        onPointerDown={move}
        onPointerLeave={leave}
        style={{ touchAction: 'pan-y' }}
      >
        <defs>
          <linearGradient id="rp-ele-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.35" />
            <stop offset="100%" stopColor="var(--accent)" stopOpacity="0.03" />
          </linearGradient>
        </defs>
        {geo.yTicks.map((v) => (
          <g key={`y${v}`}>
            <line x1={PAD.left} x2={width - PAD.right} y1={geo.y(v)} y2={geo.y(v)} className="rp-chart-grid" />
            <text x={PAD.left - 6} y={geo.y(v)} dy="0.32em" textAnchor="end" className="rp-chart-tick">
              {Math.round(v)}
            </text>
          </g>
        ))}
        {geo.xTicks.map((v) => (
          <text key={`x${v}`} x={geo.x(v * 1000)} y={HEIGHT - 6} textAnchor="middle" className="rp-chart-tick">
            {Number.isInteger(v) ? v : v.toFixed(1)}
          </text>
        ))}
        <path d={geo.area} fill="url(#rp-ele-fill)" />
        <path d={geo.line} fill="none" stroke="var(--accent)" strokeWidth={2} strokeLinejoin="round" />
        {hovered && hovered.eleM != null ? (
          <g pointerEvents="none">
            <line x1={hx} x2={hx} y1={PAD.top} y2={PAD.top + geo.ih} className="rp-chart-cross" />
            <circle cx={hx} cy={geo.y(hovered.eleM)} r={4.5} fill="var(--accent)" stroke="var(--surface)" strokeWidth={2} />
          </g>
        ) : null}
      </svg>
      <span className="rp-chart-unit rp-chart-unit-y">m</span>
      <span className="rp-chart-unit rp-chart-unit-x">km</span>
      {hovered ? (
        <div className="rp-chart-tip" style={{ left: tipLeft }}>
          <strong>{(hovered.distM / 1000).toFixed(2)} km</strong>
          <span>{hovered.eleM == null ? '無海拔' : `${Math.round(hovered.eleM)} m`}</span>
          <span>{hovered.eleM == null ? '' : `${hovered.gradePct > 0 ? '+' : ''}${hovered.gradePct.toFixed(1)}%`}</span>
        </div>
      ) : null}
    </div>
  );
}
