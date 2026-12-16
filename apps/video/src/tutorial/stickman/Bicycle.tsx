/**
 * 公路車（側面）：輪子轉、曲柄與踏板跟著曲柄角繞圈。座標以五通 BB 為原點，與 `BIKE` 幾何一致。
 * 遠側曲柄畫在 `layer="far"`，車架與近側曲柄畫在 `layer="near"`，讓車手的遠側腳夾在中間。
 */
import { INK } from '../theme.js';
import { BIKE, pedalPositions } from './kinematics.js';

export type HandlebarDevice = 'phone' | 'karoo' | 'garmin' | null;

interface BicycleProps {
  /** 曲柄角（弧度） */
  theta: number;
  /** 輪子轉角（弧度） */
  wheelAngle: number;
  frameColor: string;
  layer: 'far' | 'near';
  device?: HandlebarDevice;
  /** 車把裝置螢幕亮起（0–1，收到訊息時閃一下） */
  deviceGlow?: number;
}

function Wheel({ cx, cy, angle }: { cx: number; cy: number; angle: number }) {
  const spokes = Array.from({ length: 8 }, (_, i) => angle + (i * Math.PI) / 4);
  const r = BIKE.wheelR;
  return (
    <g>
      <circle cx={cx} cy={cy} r={r} fill="none" stroke={INK} strokeWidth={6} />
      <circle cx={cx} cy={cy} r={r - 5} fill="none" stroke="#94a3b8" strokeWidth={2} />
      {spokes.map((a, i) => (
        <line
          key={i}
          x1={cx}
          y1={cy}
          x2={cx + Math.cos(a) * (r - 5)}
          y2={cy + Math.sin(a) * (r - 5)}
          stroke="#64748b"
          strokeWidth={1.4}
        />
      ))}
      {/* 輪框上的反光片：一眼看得出輪子在轉 */}
      <circle cx={cx + Math.cos(angle) * (r - 9)} cy={cy + Math.sin(angle) * (r - 9)} r={3} fill="#f59e0b" />
      <circle cx={cx} cy={cy} r={3.5} fill={INK} />
    </g>
  );
}

function Crank({ theta, opacity }: { theta: number; opacity: number }) {
  const p = { x: Math.cos(theta) * BIKE.crank, y: Math.sin(theta) * BIKE.crank };
  return (
    <g opacity={opacity}>
      <line x1={0} y1={0} x2={p.x} y2={p.y} stroke="#475569" strokeWidth={4} strokeLinecap="round" />
      <line x1={p.x - 6} y1={p.y} x2={p.x + 6} y2={p.y} stroke={INK} strokeWidth={4} strokeLinecap="round" />
    </g>
  );
}

const DEVICE_STYLE: Record<Exclude<HandlebarDevice, null>, { w: number; h: number; body: string }> = {
  phone: { w: 9, h: 15, body: '#111827' },
  karoo: { w: 9, h: 14, body: '#0f172a' },
  garmin: { w: 11, h: 10, body: '#1f2937' },
};

export function Bicycle({ theta, wheelAngle, frameColor, layer, device = null, deviceGlow = 0 }: BicycleProps) {
  const pedals = pedalPositions(theta);
  if (layer === 'far') {
    return <Crank theta={theta + Math.PI} opacity={0.75} />;
  }
  const { rearAxle, frontAxle, saddle, seatCluster, headTop, headBottom, hoods } = BIKE;
  // 車架畫成「深色描邊＋車架色」，跟深色的腿分得開
  const frame = (x1: number, y1: number, x2: number, y2: number, w = 5) => (
    <g>
      <line x1={x1} y1={y1} x2={x2} y2={y2} stroke={INK} strokeWidth={w + 3} strokeLinecap="round" />
      <line x1={x1} y1={y1} x2={x2} y2={y2} stroke={frameColor} strokeWidth={w} strokeLinecap="round" />
    </g>
  );
  const ds = device ? DEVICE_STYLE[device] : null;
  return (
    <g>
      <Wheel cx={rearAxle.x} cy={rearAxle.y} angle={wheelAngle} />
      <Wheel cx={frontAxle.x} cy={frontAxle.y} angle={wheelAngle} />
      {/* 車架 */}
      {frame(0, 0, rearAxle.x, rearAxle.y)}
      {frame(seatCluster.x, seatCluster.y, rearAxle.x, rearAxle.y, 4)}
      {frame(0, 0, seatCluster.x, seatCluster.y)}
      {frame(seatCluster.x, seatCluster.y, headTop.x, headTop.y + 3)}
      {frame(0, 0, headBottom.x, headBottom.y, 6)}
      {frame(headTop.x, headTop.y, headBottom.x, headBottom.y, 6)}
      {frame(headBottom.x, headBottom.y, frontAxle.x, frontAxle.y, 4)}
      {/* 座管與座墊 */}
      <line x1={seatCluster.x} y1={seatCluster.y} x2={saddle.x} y2={saddle.y + 3} stroke="#475569" strokeWidth={4} />
      <path d={`M ${saddle.x - 12} ${saddle.y + 1} Q ${saddle.x} ${saddle.y - 4} ${saddle.x + 10} ${saddle.y + 2}`} stroke={INK} strokeWidth={5} fill="none" strokeLinecap="round" />
      {/* 龍頭與彎把 */}
      <line x1={headTop.x} y1={headTop.y} x2={hoods.x - 4} y2={hoods.y - 1} stroke="#475569" strokeWidth={4} strokeLinecap="round" />
      <path d={`M ${hoods.x - 5} ${hoods.y - 1} Q ${hoods.x + 6} ${hoods.y - 2} ${hoods.x + 4} ${hoods.y + 10} Q ${hoods.x + 2} ${hoods.y + 16} ${hoods.x - 3} ${hoods.y + 15}`} stroke={INK} strokeWidth={4} fill="none" strokeLinecap="round" />
      {ds && (
        <g transform={`translate(${headTop.x + 2}, ${headTop.y - ds.h - 2})`}>
          <rect width={ds.w} height={ds.h} rx={2} fill={ds.body} stroke="#94a3b8" strokeWidth={1} />
          <rect x={1.5} y={1.5} width={ds.w - 3} height={ds.h - 3} rx={1} fill="#38bdf8" opacity={0.35 + 0.65 * deviceGlow} />
        </g>
      )}
      {/* 齒盤、鏈條、近側曲柄 */}
      <line x1={0} y1={-9} x2={rearAxle.x} y2={rearAxle.y - 5} stroke="#64748b" strokeWidth={1.6} />
      <line x1={0} y1={9} x2={rearAxle.x} y2={rearAxle.y + 5} stroke="#64748b" strokeWidth={1.6} />
      <circle cx={0} cy={0} r={10} fill="none" stroke="#475569" strokeWidth={3} />
      <circle cx={rearAxle.x} cy={rearAxle.y} r={5} fill="none" stroke="#475569" strokeWidth={2} />
      <Crank theta={theta} opacity={1} />
      <circle cx={pedals.near.x} cy={pedals.near.y} r={1} fill={INK} />
    </g>
  );
}
