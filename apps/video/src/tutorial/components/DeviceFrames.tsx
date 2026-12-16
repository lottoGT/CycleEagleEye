/**
 * 裝置框：手機、Karoo 3（直式）、Garmin Edge，以及只有圓角遮罩＋陰影的 `card`。
 * 框內放截圖或錄影（`src`，.mp4/.webm/.mov 當錄影、靜音播放），或任意元件（children，疊在上面）。
 * 素材缺少時顯示佔位框。外形是簡化的示意，不是產品照片。
 */
import type { ReactNode } from 'react';
import { Img, OffthreadVideo } from 'remotion';
import { tutorialAssetUrl } from '../assets.js';
import { DEVICE_SCREEN_RATIO } from '../layout.js';
import { FONT_FAMILY } from '../theme.js';
import type { OverlayDevice } from '../types.js';
import { Placeholder } from './Basics.js';

export type DeviceKind = OverlayDevice;
export { DEVICE_SCREEN_RATIO };

interface DeviceFrameProps {
  kind: DeviceKind;
  /** 螢幕寬度（px），高度依裝置比例（card 用 aspect） */
  width: number;
  /** card 的寬高比（寬 / 高） */
  aspect?: number;
  /** 截圖或錄影路徑（相對於 tutorial 素材資料夾） */
  src?: string;
  srcAvailable?: boolean;
  pending?: string;
  children?: ReactNode;
  /** card 的圓角 */
  radius?: number;
  shadow?: boolean;
  wordmark?: boolean;
}

const SHADOW = '0 24px 60px rgba(0,0,0,0.45)';

export function isVideoSrc(src: string): boolean {
  return /\.(mp4|webm|mov)$/i.test(src);
}

function Screen({ src, srcAvailable, pending, children, radius }: Pick<DeviceFrameProps, 'src' | 'srcAvailable' | 'pending' | 'children'> & { radius: number }) {
  let media: ReactNode = null;
  if (src && srcAvailable) {
    media = isVideoSrc(src) ? (
      <OffthreadVideo src={tutorialAssetUrl(src)} muted style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
    ) : (
      <Img src={tutorialAssetUrl(src)} style={{ width: '100%', height: '100%', objectFit: 'cover', objectPosition: 'top center' }} />
    );
  } else if (src) {
    media = <Placeholder pending={pending ?? src} compact />;
  }
  return (
    <div style={{ position: 'relative', width: '100%', height: '100%', overflow: 'hidden', borderRadius: radius, background: '#0b1120' }}>
      {media}
      {children && <div style={{ position: 'absolute', inset: 0 }}>{children}</div>}
    </div>
  );
}

export function DeviceFrame({ kind, width, aspect, radius = 24, shadow = true, wordmark = true, ...rest }: DeviceFrameProps) {
  const boxShadow = shadow ? SHADOW : undefined;
  if (kind === 'card') {
    return (
      <div style={{ width, height: width / (aspect ?? 16 / 9), borderRadius: radius, overflow: 'hidden', boxShadow, border: '4px solid rgba(255,255,255,0.9)', boxSizing: 'border-box' }}>
        <Screen {...rest} radius={radius - 4} />
      </div>
    );
  }
  const h = width * DEVICE_SCREEN_RATIO[kind];
  if (kind === 'phone') {
    const bezel = width * 0.045;
    return (
      <div
        style={{
          width: width + bezel * 2,
          height: h + bezel * 2,
          padding: bezel,
          boxSizing: 'border-box',
          borderRadius: width * 0.16,
          background: '#111827',
          border: '3px solid #475569',
          boxShadow,
          position: 'relative',
        }}
      >
        <Screen {...rest} radius={width * 0.12} />
        <div style={{ position: 'absolute', top: bezel + 8, left: '50%', width: width * 0.3, height: width * 0.07, marginLeft: -width * 0.15, borderRadius: 999, background: '#111827' }} />
      </div>
    );
  }
  if (kind === 'karoo') {
    const side = width * 0.07;
    const top = width * 0.1;
    const bottom = width * 0.2;
    return (
      <div
        style={{
          width: width + side * 2,
          height: h + top + bottom,
          padding: `${top}px ${side}px ${bottom}px`,
          boxSizing: 'border-box',
          borderRadius: width * 0.1,
          background: 'linear-gradient(180deg, #1f2937, #0b1120)',
          border: '3px solid #334155',
          boxShadow,
          position: 'relative',
          fontFamily: FONT_FAMILY,
        }}
      >
        <Screen {...rest} radius={8} />
        <div style={{ position: 'absolute', bottom: bottom * 0.3, left: side + width * 0.12, width: width * 0.28, height: bottom * 0.36, borderRadius: 8, background: '#334155' }} />
        <div style={{ position: 'absolute', bottom: bottom * 0.3, right: side + width * 0.12, width: width * 0.28, height: bottom * 0.36, borderRadius: 8, background: '#334155' }} />
        {wordmark && <div style={{ position: 'absolute', top: top * 0.22, left: 0, right: 0, textAlign: 'center', color: '#94a3b8', fontSize: top * 0.45, fontWeight: 800, letterSpacing: 2 }}>
          KAROO
        </div>}
      </div>
    );
  }
  const pad = width * 0.1;
  return (
    <div
      style={{
        width: width + pad * 2,
        height: h + pad * 2.4,
        padding: `${pad}px ${pad}px ${pad * 1.4}px`,
        boxSizing: 'border-box',
        borderRadius: width * 0.14,
        background: '#111827',
        border: `${Math.max(3, width * 0.02)}px solid #4b5563`,
        boxShadow,
        position: 'relative',
        fontFamily: FONT_FAMILY,
      }}
    >
      <Screen {...rest} radius={6} />
      <div style={{ position: 'absolute', left: -8, top: '30%', width: 8, height: 46, borderRadius: 4, background: '#6b7280' }} />
      <div style={{ position: 'absolute', right: -8, top: '30%', width: 8, height: 46, borderRadius: 4, background: '#6b7280' }} />
      {wordmark && <div style={{ position: 'absolute', bottom: pad * 0.35, left: 0, right: 0, textAlign: 'center', color: '#9ca3af', fontSize: pad * 0.6, fontWeight: 800, letterSpacing: 2 }}>
        EDGE
      </div>}
    </div>
  );
}
