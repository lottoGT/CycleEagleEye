import React from 'react';
import { AbsoluteFill, Img, staticFile } from 'remotion';
import { ice, lime, clamp, type Rect } from './Desktop.js';

// All coordinates refer to the original phone viewport in CSS pixels.
export type PhoneCut = [
  start: number,
  file: string,
  title: string,
  tip: string,
  top: number,
  focus?: Rect,
  point?: [number, number],
];

export function Phone({
  cut,
  t,
  width,
  height,
}: {
  cut: PhoneCut;
  t: number;
  width: number;
  height: number;
}) {
  const [start, file, title, tip, top, focus, point] = cut;
  const age = t - start;
  const z = 1170 / width,
    scale = 686 / height;
  const src = staticFile(file + '.png');
  const tap = point ?? (focus ? ([focus[0] + focus[2] * 0.8, focus[1] + focus[3] * 0.65] as const) : null);
  const pulse = clamp((age - 0.15) / 0.64);
  return (
    <AbsoluteFill
      style={{
        background: 'linear-gradient(110deg,#15404b,#0e2936)',
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 112,
      }}
    >
      <div
        style={{
          position: 'relative',
          borderRadius: 32,
          border: '9px solid #040f17',
          boxShadow: '0 0 0 2px #a4bbc1',
          overflow: 'hidden',
          width: width * scale,
          height: 686,
          boxSizing: 'content-box',
        }}
      >
        <Img src={src} style={{ width: '100%' }} />
        <div
          style={{
            position: 'absolute',
            left: 0,
            top: top * scale,
            width: '100%',
            height: (520 / z) * scale,
            border: '4px solid #ff482a',
            boxShadow: '0 0 0 900px #081c2952',
          }}
        />
      </div>
      <div style={{ width: 1170 }}>
        <div style={{ fontSize: 56, fontWeight: 800, marginBottom: 16, color: lime }}>{title}</div>
        <div style={{ position: 'relative', height: 520, borderRadius: 20, overflow: 'hidden' }}>
          <Img src={src} style={{ position: 'absolute', width: '100%', top: -top * z }} />
          {focus && (
            <div
              style={{
                position: 'absolute',
                left: focus[0] * z - 5,
                top: (focus[1] - top) * z - 5,
                width: focus[2] * z + 10,
                height: focus[3] * z + 10,
                border: '8px solid #f03721',
                borderRadius: 24,
                boxShadow: '0 0 0 3px #fff9',
              }}
            />
          )}
          {tap && (
            <div
              style={{
                position: 'absolute',
                left: tap[0] * z - 54,
                top: (tap[1] - top) * z - 54,
                width: 108,
                height: 108,
                border: '8px solid #ff482a',
                borderRadius: '50%',
                background: '#fff4',
                transform: 'scale(' + (0.28 + 1.2 * pulse) + ')',
                opacity: 1 - pulse,
              }}
            />
          )}
        </div>
        <div style={{ color: ice, fontSize: 38, marginTop: 16 }}>{tip}</div>
      </div>
    </AbsoluteFill>
  );
}
