import { useEffect, useState } from 'react';
import type { CctvCamera } from '@cgel/shared';
import { CctvLightbox } from '../map-data/CctvLightbox.js';

/** 前方（含目前位置往後 lookBehindM 公尺內）最近的攝影機 */
export function nearestCameraAhead(
  cameras: readonly CctvCamera[],
  distM: number,
  lookBehindM = 100,
): CctvCamera | null {
  let best: CctvCamera | null = null;
  for (const c of cameras) {
    if (c.routeDistM < distM - lookBehindM) continue;
    if (!best || c.routeDistM < best.routeDistM) best = c;
  }
  return best;
}

/** 在網址上加時間參數讓瀏覽器重新抓圖，保留原本的查詢參數 */
export function withCacheBust(url: string, stamp: number): string {
  return `${url}${url.includes('?') ? '&' : '?'}_=${stamp}`;
}

interface Props {
  cameras: readonly CctvCamera[];
  currentDistM: number;
  /** 畫面重新載入的間隔 */
  refreshMs?: number;
}

export function CctvPanel({ cameras, currentDistM, refreshMs = 15_000 }: Props) {
  const cam = nearestCameraAhead(cameras, currentDistM);
  const [stamp, setStamp] = useState(() => Date.now());
  const [failed, setFailed] = useState(false);
  const [lightboxCam, setLightboxCam] = useState<CctvCamera | null>(null);

  useEffect(() => {
    setFailed(false);
    setStamp(Date.now());
    if (!cam?.snapshotUrl) return;
    const timer = window.setInterval(() => setStamp(Date.now()), refreshMs);
    return () => window.clearInterval(timer);
  }, [cam?.id, cam?.snapshotUrl, refreshMs]);

  if (!cam) {
    return (
      <div className="ge-cctv">
        <h3>沿線 CCTV</h3>
        <p className="ge-muted">這段路線附近沒有攝影機</p>
      </div>
    );
  }

  const aheadKm = Math.max(0, cam.routeDistM - currentDistM) / 1000;
  return (
    <div className="ge-cctv">
      <h3>沿線 CCTV</h3>
      <div className="ge-cctv-title">
        <strong>{cam.name}</strong>
        <span className="ge-muted">
          {cam.road ? `${cam.road} · ` : ''}前方 {aheadKm.toFixed(1)} km
        </span>
      </div>
      {cam.snapshotUrl && !failed ? (
        <button
          type="button"
          className="md-cctv-trigger"
          aria-label={`放大檢視 ${cam.name}`}
          onClick={() => setLightboxCam(cam)}
        >
          <img
            className="ge-cctv-img"
            src={withCacheBust(cam.snapshotUrl, stamp)}
            alt={`${cam.name} 即時畫面`}
            onError={() => setFailed(true)}
          />
          <span className="md-cctv-zoom" aria-hidden="true">
            {cam.streamUrl ? '即時放大' : '放大'}
          </span>
        </button>
      ) : (
        <button
          type="button"
          className="md-cctv-frame md-cctv-clickable"
          aria-label={`放大檢視 ${cam.name}`}
          onClick={() => setLightboxCam(cam)}
        >
          <span className="ge-muted">{cam.snapshotUrl ? '畫面暫時無法載入' : '這支攝影機沒有提供靜態畫面'}</span>
          <span className="md-cctv-zoom" aria-hidden="true">
            {cam.streamUrl ? '即時放大' : '放大'}
          </span>
        </button>
      )}
      {lightboxCam ? <CctvLightbox camera={lightboxCam} onClose={() => setLightboxCam(null)} /> : null}
    </div>
  );
}
