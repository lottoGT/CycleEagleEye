/**
 * 四種天氣的手繪柔和 2D 氛圍疊層（T-20261125-09）：
 * - sunny：太陽已移入 3D 天空層（會自然被山坡與樹冠遮擋），僅加極淡暖光氛圍；
 * - cloudy：柔和冷灰陰天薄紗；
 * - rain：柔和半透明斜向雨絲＋水彩雨霧冷調；
 * - windy：無粗黑描邊的手繪葉片隨風翻轉飄飛＋輕柔水彩風線（搭配 3D 長草大幅草浪）。
 */
import { useMemo } from 'react';
import { AbsoluteFill } from 'remotion';
import { createRng } from './prng.js';
import type { ToonWeather } from './types.js';
import { computeRainDrops, computeWindLeaves } from './weatherMath.js';

function SunnyWarmth({ width, height }: { width: number; height: number }) {
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} style={{ position: 'absolute', inset: 0 }}>
      <defs>
        <radialGradient id="sunny-air-glow" cx="76%" cy="22%" r="58%">
          <stop offset="0%" stopColor="#fff8dc" stopOpacity="0.14" />
          <stop offset="55%" stopColor="#ffeeb8" stopOpacity="0.04" />
          <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
        </radialGradient>
      </defs>
      <rect width={width} height={height} fill="url(#sunny-air-glow)" />
    </svg>
  );
}

function RainLayer({ frame, fps, width, height }: { frame: number; fps: number; width: number; height: number }) {
  const drops = useMemo(() => computeRainDrops(frame, 155, width, height, fps), [frame, fps, width, height]);
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} style={{ position: 'absolute', inset: 0 }}>
      <defs>
        <linearGradient id="rain-veil" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#2c3e4f" stopOpacity="0.22" />
          <stop offset="50%" stopColor="#3c5062" stopOpacity="0.08" />
          <stop offset="100%" stopColor="#1e2f3d" stopOpacity="0.20" />
        </linearGradient>
      </defs>
      <rect width={width} height={height} fill="url(#rain-veil)" />
      {drops.map((d) => (
        <line
          key={d.id}
          x1={d.x1}
          y1={d.y1}
          x2={d.x2}
          y2={d.y2}
          stroke="#e2eef8"
          strokeOpacity={d.opacity}
          strokeWidth={d.strokeWidth}
          strokeLinecap="round"
        />
      ))}
    </svg>
  );
}

function WindLayer({ frame, fps, width, height }: { frame: number; fps: number; width: number; height: number }) {
  const leaves = useMemo(() => computeWindLeaves(frame, 36, width, height, fps), [frame, fps, width, height]);

  const gusts = useMemo(() => {
    const rng = createRng(4411);
    const t = frame / fps;
    const items: Array<{ id: number; x: number; y: number; len: number; opacity: number }> = [];
    const span = width + 760;
    for (let i = 0; i < 9; i++) {
      const startX = rng() * span;
      const y = 240 + rng() * (height - 480);
      const speed = 980 + rng() * 540;
      const len = 200 + rng() * 230;
      const x = ((((startX - t * speed) % span) + span) % span) - 380;
      items.push({ id: i, x, y, len, opacity: 0.18 + rng() * 0.18 });
    }
    return items;
  }, [frame, fps, width, height]);

  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} style={{ position: 'absolute', inset: 0 }}>
      {gusts.map((g) => (
        <path
          key={g.id}
          d={`M ${g.x} ${g.y} Q ${g.x + g.len * 0.45} ${g.y - 18} ${g.x + g.len} ${g.y + 5}`}
          fill="none"
          stroke="#f4fbff"
          strokeWidth={3.2}
          strokeOpacity={g.opacity}
          strokeLinecap="round"
        />
      ))}
      {leaves.map((leaf) => {
        const sy = Math.sign(leaf.flipY || 1) * Math.max(0.28, Math.abs(leaf.flipY));
        return (
          <g
            key={leaf.id}
            transform={`translate(${leaf.x.toFixed(1)} ${leaf.y.toFixed(1)}) rotate(${leaf.rotationDeg.toFixed(1)}) scale(${leaf.scale.toFixed(2)} ${(leaf.scale * sy).toFixed(2)})`}
            opacity={leaf.opacity}
          >
            {/* 手繪柔和水彩葉片（雙色明暗、無粗黑描邊） */}
            <path
              d="M -24 0 C -12 -15, 11 -14, 25 0 C 11 14, -12 15, -24 0 Z"
              fill={leaf.color}
            />
            <path
              d="M -24 0 C -12 0, 11 1, 25 0 C 11 14, -12 15, -24 0 Z"
              fill={leaf.shadeColor}
              fillOpacity={0.55}
            />
            <line
              x1={-20}
              y1={0}
              x2={18}
              y2={0}
              stroke="#f7f9e8"
              strokeOpacity={0.45}
              strokeWidth={1.6}
              strokeLinecap="round"
            />
          </g>
        );
      })}
    </svg>
  );
}

function CloudyVeil({ width, height }: { width: number; height: number }) {
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} style={{ position: 'absolute', inset: 0 }}>
      <defs>
        <linearGradient id="cloudy-veil" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#354656" stopOpacity="0.18" />
          <stop offset="42%" stopColor="#4c5f70" stopOpacity="0.05" />
          <stop offset="100%" stopColor="#2c3b49" stopOpacity="0.12" />
        </linearGradient>
      </defs>
      <rect width={width} height={height} fill="url(#cloudy-veil)" />
    </svg>
  );
}

interface ToonWeatherOverlayProps {
  weather: ToonWeather;
  frame: number;
  fps: number;
  width: number;
  height: number;
}

export function ToonWeatherOverlay({ weather, frame, fps, width, height }: ToonWeatherOverlayProps) {
  return (
    <AbsoluteFill style={{ pointerEvents: 'none' }}>
      {weather === 'sunny' && <SunnyWarmth width={width} height={height} />}
      {weather === 'cloudy' && <CloudyVeil width={width} height={height} />}
      {weather === 'rain' && <RainLayer frame={frame} fps={fps} width={width} height={height} />}
      {weather === 'windy' && <WindLayer frame={frame} fps={fps} width={width} height={height} />}
    </AbsoluteFill>
  );
}
