import React from 'react';
import { AbsoluteFill, Img, interpolate, staticFile } from 'remotion';
import type { Cue } from './narration.js';

export const lime = '#c2fa55',
  ink = '#081d27',
  ice = '#d5e7ea';
export const clamp = (n: number) => Math.min(1, Math.max(0, n));
export type Rect = [number, number, number, number];

export function Subtitles({ cue }: { cue: Cue }) {
  return (
    <div
      style={{
        position: 'absolute',
        bottom: 0,
        height: 238,
        width: '100%',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        whiteSpace: 'nowrap',
        lineHeight: 1.33,
      }}
    >
      <div style={{ fontSize: 76, fontWeight: 800 }}>{cue.text}</div>
      <div style={{ fontSize: 46, color: ice, fontWeight: 500, marginTop: 6 }}>{cue.en}</div>
    </div>
  );
}

export function Pointer({ x, y, age }: { x: number; y: number; age: number }) {
  const t = clamp(age / 0.42);
  return (
    <div
      style={{
        position: 'absolute',
        left: x,
        top: y,
        transform: 'translate(' + (1 - t) ** 2 * 80 + 'px,' + (1 - t) ** 2 * 42 + 'px)',
      }}
    >
      <div
        style={{
          position: 'absolute',
          width: 98,
          height: 98,
          left: -49,
          top: -49,
          border: '8px solid #ff4a21',
          borderRadius: 100,
          transform: 'scale(' + (0.35 + clamp((age - 0.37) / 0.5)) + ')',
          opacity: age < 0.37 ? 0 : 1 - clamp((age - 0.37) / 0.5),
        }}
      />
      <svg width="54" height="66" viewBox="-4 -4 54 66" style={{ filter: 'drop-shadow(0 3px 4px #0006)' }}>
        <path
          d="M0 0L43 29L24 31L35 51L24 56L13 35L0 48Z"
          stroke="white"
          strokeWidth="4"
          fill="#091c28"
          strokeLinejoin="round"
        />
      </svg>
    </div>
  );
}

// All bounds are CSS pixels in the original 1280 × 880 browser viewport.
export function Desktop({
  file,
  center,
  zoom = 2.65,
  focus,
  age,
  point,
  children,
}: {
  file: string;
  center: [number, number];
  zoom?: number;
  focus?: Rect;
  age: number;
  point?: [number, number];
  children?: React.ReactNode;
}) {
  const left = Math.max(1920 - 1280 * zoom, Math.min(0, 960 - center[0] * zoom));
  const top = Math.max(730 - 880 * zoom, Math.min(0, 365 - center[1] * zoom));
  const pointer = point ?? (focus ? ([focus[0] + focus[2] * 0.86, focus[1] + focus[3] * 0.8] as const) : null);
  return (
    <AbsoluteFill style={{ overflow: 'hidden', background: '#faf6ef' }}>
      <Img
        src={staticFile(file + '.png')}
        style={{ position: 'absolute', left, top, width: 1280 * zoom, height: 880 * zoom }}
      />
      {focus && (
        <div
          style={{
            position: 'absolute',
            left: left + focus[0] * zoom - 10,
            top: top + focus[1] * zoom - 10,
            width: focus[2] * zoom + 20,
            height: focus[3] * zoom + 20,
            borderRadius: 20,
            border: '7px solid #ed3623',
            boxShadow: '0 0 0 3px #fff9,0 2px 18px #891b182b',
            opacity: interpolate(clamp(age / 0.24), [0, 1], [0.15, 1]),
          }}
        />
      )}
      {pointer && <Pointer x={left + pointer[0] * zoom} y={top + pointer[1] * zoom} age={age} />}
      {children}
    </AbsoluteFill>
  );
}
