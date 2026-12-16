/**
 * 截圖或錄影鏡頭：Ken Burns 推移＋紅框、箭頭、標籤。座標都以素材比例表示，
 * 標註跟素材放在同一個變換容器裡，推移時會跟著畫面走；線寬除以放大倍率，看起來粗細不變。
 * 素材缺少時顯示佔位框。
 */
import { AbsoluteFill, Easing, Img, interpolate, OffthreadVideo, spring, useCurrentFrame, useVideoConfig } from 'remotion';
import { tutorialAssetUrl } from '../assets.js';
import { fitContain, kenBurnsTransform, lerpKenBurns } from '../layout.js';
import { ACCENT, FONT_FAMILY } from '../theme.js';
import type { Annotation, AnnotationColor, ShotVisual } from '../types.js';
import { CopyrightCorner, Placeholder } from './Basics.js';

type ScreenVisual = Extract<ShotVisual, { kind: 'screen' }>;

const COLOR: Record<AnnotationColor, string> = {
  red: ACCENT.red,
  blue: ACCENT.blue,
  green: ACCENT.green,
  amber: ACCENT.amber,
};

function AnnotationLayer({
  annotations,
  width,
  height,
  progress,
  frame,
  durationInFrames,
  zoom,
}: {
  annotations: Annotation[];
  width: number;
  height: number;
  progress: number;
  frame: number;
  durationInFrames: number;
  zoom: number;
}) {
  const { fps } = useVideoConfig();
  const stroke = 7 / zoom;
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} style={{ position: 'absolute', inset: 0, overflow: 'visible' }}>
      <defs>
        {Object.entries(COLOR).map(([k, c]) => (
          <marker key={k} id={`arrow-${k}`} viewBox="0 0 10 10" refX="7" refY="5" markerWidth="4" markerHeight="4" orient="auto-start-reverse">
            <path d="M 0 0 L 10 5 L 0 10 z" fill={c} />
          </marker>
        ))}
      </defs>
      {annotations.map((a, i) => {
        if (progress < a.at || (a.until !== undefined && progress > a.until)) return null;
        const startFrame = Math.round(a.at * durationInFrames);
        const local = frame - startFrame;
        const grow = spring({ frame: local, fps, config: { damping: 14, stiffness: 140 } });
        const draw = interpolate(local, [0, 12], [0, 1], { extrapolateRight: 'clamp', easing: Easing.out(Easing.cubic) });
        const colorKey = a.color ?? 'red';
        const color = COLOR[colorKey];
        if (a.kind === 'box') {
          return (
            <rect
              key={i}
              x={a.rect.x * width}
              y={a.rect.y * height}
              width={a.rect.w * width}
              height={a.rect.h * height}
              rx={14 / zoom}
              fill="none"
              stroke={color}
              strokeWidth={stroke}
              pathLength={1}
              strokeDasharray={1}
              strokeDashoffset={1 - draw}
              style={{ filter: `drop-shadow(0 0 ${6 / zoom}px rgba(0,0,0,0.35))` }}
            />
          );
        }
        if (a.kind === 'arrow') {
          const x1 = a.from.x * width;
          const y1 = a.from.y * height;
          const x2 = x1 + (a.to.x * width - x1) * draw;
          const y2 = y1 + (a.to.y * height - y1) * draw;
          return (
            <line key={i} x1={x1} y1={y1} x2={x2} y2={y2} stroke={color} strokeWidth={stroke * 1.3} strokeLinecap="round" markerEnd={`url(#arrow-${colorKey})`} />
          );
        }
        const fontSize = 40 / zoom;
        return (
          <foreignObject key={i} x={a.x * width - 600} y={a.y * height - fontSize} width={1200} height={fontSize * 3} style={{ overflow: 'visible' }}>
            <div style={{ display: 'flex', justifyContent: 'center' }}>
              <div
                style={{
                  transform: `scale(${grow})`,
                  background: color,
                  color: '#fff',
                  fontFamily: FONT_FAMILY,
                  fontWeight: 800,
                  fontSize,
                  padding: `${fontSize * 0.2}px ${fontSize * 0.55}px`,
                  borderRadius: fontSize * 0.45,
                  whiteSpace: 'nowrap',
                  boxShadow: '0 4px 14px rgba(0,0,0,0.3)',
                }}
              >
                {a.text}
              </div>
            </div>
          </foreignObject>
        );
      })}
    </svg>
  );
}

export function ScreenShot({ visual, available, durationInFrames }: { visual: ScreenVisual; available: boolean; durationInFrames: number }) {
  const frame = useCurrentFrame();
  const { width, height, fps } = useVideoConfig();
  const progress = Math.min(1, Math.max(0, frame / Math.max(1, durationInFrames - 1)));
  const eased = Easing.inOut(Easing.cubic)(progress);
  const key = lerpKenBurns(visual.from, visual.to, eased);
  const t = kenBurnsTransform(key);
  const box = fitContain(visual.aspect, width, height);
  const isVideo = /\.(mp4|webm|mov)$/i.test(visual.src);
  const title = visual.title;
  const titleOpacity = title
    ? interpolate(progress, [0, 0.06, title.until - 0.08, title.until], [0, 1, 1, 0], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' })
    : 0;
  const titleScale = title ? spring({ frame, fps, config: { damping: 13 } }) : 1;

  return (
    <AbsoluteFill style={{ background: '#0f172a', overflow: 'hidden' }}>
      <div
        style={{
          position: 'absolute',
          left: box.left,
          top: box.top,
          width: box.width,
          height: box.height,
          transformOrigin: '0 0',
          transform: `translate(${t.tx * box.width}px, ${t.ty * box.height}px) scale(${t.scale})`,
        }}
      >
        {available ? (
          isVideo ? (
            <OffthreadVideo src={tutorialAssetUrl(visual.src)} muted style={{ width: '100%', height: '100%' }} />
          ) : (
            <Img src={tutorialAssetUrl(visual.src)} style={{ width: '100%', height: '100%', display: 'block' }} />
          )
        ) : (
          <Placeholder pending={visual.pending} />
        )}
        {visual.annotations && (
          <AnnotationLayer
            annotations={visual.annotations}
            width={box.width}
            height={box.height}
            progress={progress}
            frame={frame}
            durationInFrames={durationInFrames}
            zoom={t.scale}
          />
        )}
      </div>
      {title && titleOpacity > 0 && (
        <AbsoluteFill style={{ alignItems: 'center', justifyContent: 'center', background: `rgba(15,23,42,${0.45 * titleOpacity})` }}>
          <div style={{ opacity: titleOpacity, transform: `scale(${0.85 + 0.15 * titleScale})`, textAlign: 'center', fontFamily: FONT_FAMILY }}>
            <div style={{ fontSize: 118, fontWeight: 900, color: '#fff', textShadow: '0 6px 24px rgba(0,0,0,0.5)', letterSpacing: 1 }}>{title.text}</div>
            <div
              style={{
                marginTop: 14,
                display: 'inline-block',
                fontSize: 54,
                fontWeight: 800,
                color: '#0f172a',
                background: '#fde047',
                padding: '8px 30px',
                borderRadius: 16,
              }}
            >
              {title.sub}
            </div>
          </div>
        </AbsoluteFill>
      )}
      {visual.copyright && <CopyrightCorner text={visual.copyright} />}
    </AbsoluteFill>
  );
}
