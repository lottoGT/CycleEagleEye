import { useMemo } from 'react';
import { encodeQr, qrPath } from './qr.js';

/** 白底黑碼，保留 4 格留白，任何深色主題下都掃得到 */
export function QrCode({ value, label }: { value: string; label: string }) {
  const { d, n } = useMemo(() => {
    const qr = encodeQr(value);
    return { d: qrPath(qr), n: qr.size + 8 };
  }, [value]);
  return (
    <svg className="host-qr" viewBox={`0 0 ${n} ${n}`} role="img" aria-label={label} shapeRendering="crispEdges">
      <rect width={n} height={n} fill="#fff" />
      <path d={d} fill="#000" />
    </svg>
  );
}
