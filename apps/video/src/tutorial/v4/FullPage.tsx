import React from 'react';
import { AbsoluteFill, Img, staticFile } from 'remotion';
import type { Shot } from '../common/narration.js';
import { clamp, type Rect } from '../common/Desktop.js';

export type Capture = { width: number; height: number; fields: Record<string, Rect> };
export type Pages = { eventForm: Capture; eventLinks: Capture };

// The page stays in view at left. The reading pane uses the very same pixels,
// tracking the tall form vertically. Both views of the links page are fixed.
export function FullPage({ shot, t, pages }: { shot: Shot; t: number; pages: Pages }) {
  const form = shot.id === 'S07';
  const name = form ? 'eventForm' : 'eventLinks';
  const { width, height, fields } = pages[name];
  const keys = form
    ? ['', '', 'title', 'meeting', 'time', 'route', 'rules', 'create']
    : ['rider', 'spectator', 'both', 'both', 'reminder', 'qr', 'support', 'support'];
  const index = Math.max(0, shot.cues.findLastIndex((c) => c.startMs <= t * 1000));
  const key = keys[index]!;
  const focus = key === 'both' ? ['rider', 'spectator'] : key ? [key] : [];
  const zoom = form ? 1.78 : 2.11;
  const center = (k: string) => {
    const [, y, , h] = fields[k]!;
    return Math.max(58 + 365 / zoom, Math.min(height - 365 / zoom, y + h / 2));
  };
  let y = form ? 58 + 365 / zoom : 10 + (fields.reminder![1] + fields.support![1] + fields.support![3]) / 2;
  if (form) {
    shot.cues.forEach((cue, i) => {
      if (!keys[i]) return;
      const u = clamp((t - cue.startMs / 1000 + 0.30) / 0.55);
      y += (center(keys[i]!) - y) * u * u * (3 - 2 * u);
    });
  }
  function page(scale: number, left: number, top: number, stroke: number) {
    return (
      <div style={{ position: 'absolute', top, left, width: width * scale, height: height * scale }}>
        <Img src={staticFile(name + '.png')} style={{ width: '100%', height: '100%' }} />
        {focus.map((field) => {
          const [x, y, w, h] = fields[field]!;
          return (
            <div key={field} style={{
              position: 'absolute', left: x * scale - stroke, top: y * scale - stroke,
              width: w * scale + 2 * stroke, height: h * scale + 2 * stroke,
              boxSizing: 'border-box', border: stroke + 'px solid #ed3123',
              borderRadius: stroke * 2, boxShadow: '0 0 0 2px #fff9',
            }} />
          );
        })}
      </div>
    );
  }
  const overview = 706 / height;
  const [x, , w] = fields[form ? 'title' : 'rider']!;
  return (
    <AbsoluteFill style={{ background: '#123441' }}>
      {page(overview, (502 - width * overview) / 2, 12, 4)}
      <AbsoluteFill style={{ left: 502, width: 1390, overflow: 'hidden', background: '#faf6ef' }}>
        {page(zoom, 695 - (x + w / 2) * zoom, 365 - y * zoom, 7)}
      </AbsoluteFill>
    </AbsoluteFill>
  );
}
