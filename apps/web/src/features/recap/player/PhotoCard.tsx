/**
 * 回顧動畫中的照片彈出卡片。
 * 所有位移、縮放與透明度皆為 photoProgress (0..1) 的純函式，
 * 不使用 CSS animation / requestAnimationFrame 真實時間，確保逐格錄影（?render=1）精準對應。
 */
import type { RecapPhoto } from '@cgel/shared';

export interface ScreenAnchor {
  x: number;
  y: number;
}

export interface PhotoCardMotion {
  opacity: number;
  scale: number;
  /** 0 = 位於畫面中央展示區，1 = 位於光點錨點位置 */
  anchorWeight: number;
}

function easeOutCubic(t: number): number {
  const u = 1 - Math.min(1, Math.max(0, t));
  return 1 - u * u * u;
}

function easeInCubic(t: number): number {
  const u = Math.min(1, Math.max(0, t));
  return u * u * u;
}

/** 依停留進度 0..1 計算彈出 → 停留 → 收起的純函式動效 */
export function photoCardMotion(progress: number, reducedMotion: boolean): PhotoCardMotion {
  const p = Math.min(1, Math.max(0, progress));
  const enterEnd = 0.16;
  const exitStart = 0.84;

  if (reducedMotion) {
    if (p < 0.08) return { opacity: p / 0.08, scale: 1, anchorWeight: 0 };
    if (p > 0.92) return { opacity: (1 - p) / 0.08, scale: 1, anchorWeight: 0 };
    return { opacity: 1, scale: 1, anchorWeight: 0 };
  }

  if (p < enterEnd) {
    const e = easeOutCubic(p / enterEnd);
    return {
      opacity: Math.min(1, e * 1.15),
      scale: 0.24 + 0.76 * e,
      anchorWeight: 1 - e,
    };
  }
  if (p > exitStart) {
    const e = easeInCubic((p - exitStart) / (1 - exitStart));
    return {
      opacity: Math.max(0, 1 - e * 1.1),
      scale: 1 - 0.76 * e,
      anchorWeight: e,
    };
  }
  return { opacity: 1, scale: 1, anchorWeight: 0 };
}

export interface PhotoCardProps {
  photo: RecapPhoto;
  progress: number;
  index: number;
  total: number;
  /** 光點在視窗內的像素座標（用於從該點彈出與畫出錨點提示） */
  anchor: ScreenAnchor | null;
  viewport: { width: number; height: number };
  reducedMotion: boolean;
}

export function PhotoCard({
  photo,
  progress,
  index,
  total,
  anchor,
  viewport,
  reducedMotion,
}: PhotoCardProps) {
  const motion = photoCardMotion(progress, reducedMotion);
  const centerX = viewport.width / 2;
  const centerY = viewport.height * 0.44;
  const dx = anchor ? (anchor.x - centerX) * motion.anchorWeight : 0;
  const dy = anchor ? (anchor.y - centerY) * motion.anchorWeight : 0;

  return (
    <div className="rc-photo-layer" aria-live="polite">
      {anchor ? (
        <span
          className="rc-photo-beacon"
          style={{
            left: `${anchor.x}px`,
            top: `${anchor.y}px`,
            opacity: motion.opacity,
          }}
          aria-hidden
        />
      ) : null}
      <figure
        className="rc-photo-card"
        style={{
          opacity: motion.opacity,
          transform: `translate(-50%, -50%) translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0) scale(${motion.scale.toFixed(4)})`,
        }}
      >
        <div className="rc-photo-frame">
          <img
            src={photo.imageUrl}
            alt={photo.caption ?? `${photo.uploader.name} 拍攝的照片`}
            data-recap-photo-id={photo.id}
            decoding="sync"
            loading="eager"
          />
          <span className="rc-photo-counter">
            {index + 1} / {total}
          </span>
        </div>
        <figcaption className="rc-photo-meta">
          <span className="rc-photo-uploader">{photo.uploader.name}</span>
          {photo.caption ? <p className="rc-photo-caption">{photo.caption}</p> : null}
        </figcaption>
      </figure>
    </div>
  );
}
