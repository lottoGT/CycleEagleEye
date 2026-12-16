/**
 * 終點慶祝：全畫面的 canvas 疊在 3D 上（不擋點擊），彩帶飄落加煙花，幾秒後自己消失。
 * 使用者設定「減少動態效果」時不播放。
 */
import { useEffect, useRef, useState } from 'react';
import { burstTimes, rng, spawnBurst, spawnConfetti, stepParticles, type Particle } from './particles.js';

const DURATION_S = 7;

export function Celebration({ onDone }: { onDone?: () => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [skip] = useState(() => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false);

  useEffect(() => {
    const canvas = ref.current;
    if (skip || !canvas) {
      onDone?.();
      return;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const resize = () => {
      canvas.width = canvas.clientWidth * dpr;
      canvas.height = canvas.clientHeight * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    window.addEventListener('resize', resize);
    const r = rng(Date.now() % 100000);
    const W = () => canvas.clientWidth;
    const H = () => canvas.clientHeight;
    let ps: Particle[] = spawnConfetti(r, Math.round(W() / 4), W());
    const bursts = burstTimes(DURATION_S - 2);
    let elapsed = 0;
    let last = performance.now();
    let raf = 0;
    const frame = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      elapsed += dt;
      while (bursts.length && bursts[0]! <= elapsed) {
        bursts.shift();
        ps = ps.concat(spawnBurst(r, W() * (0.15 + r() * 0.7), H() * (0.15 + r() * 0.3)));
      }
      if (elapsed < 2) ps = ps.concat(spawnConfetti(r, 2, W()));
      ps = stepParticles(ps, dt, H());
      ctx.clearRect(0, 0, W(), H());
      for (const p of ps) {
        ctx.globalAlpha = Math.min(1, p.life / Math.min(1, p.maxLife));
        ctx.fillStyle = p.color;
        if (p.kind === 'spark') {
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.save();
          ctx.translate(p.x, p.y);
          ctx.rotate(p.spin);
          ctx.fillRect(-p.size / 2, -p.size / 4, p.size, (p.size / 2) * Math.abs(Math.cos(p.spin * 1.7)) + 1);
          ctx.restore();
        }
      }
      ctx.globalAlpha = 1;
      if (elapsed < DURATION_S || ps.length > 0) raf = requestAnimationFrame(frame);
      else onDone?.();
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', resize);
    };
  }, [skip]);

  if (skip) return null;
  return <canvas ref={ref} className="sp-celebration" aria-hidden />;
}
