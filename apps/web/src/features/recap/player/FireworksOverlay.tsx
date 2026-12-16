/**
 * 終點煙火 2D canvas 疊層。
 * 完全由 props.elapsedMs 驅動（沒有內部 requestAnimationFrame），確保即時播放與 ?render=1 逐格一致。
 */
import { useEffect, useRef } from 'react';
import { computeFireworksFrame, drawFireworksFrame } from './fireworks.js';

export interface FireworksOverlayProps {
  elapsedMs: number;
  viewport: { width: number; height: number };
  reducedMotion: boolean;
}

export function FireworksOverlay({ elapsedMs, viewport, reducedMotion }: FireworksOverlayProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const width = viewport.width || canvas.clientWidth;
    const height = viewport.height || canvas.clientHeight;
    if (width <= 0 || height <= 0) return;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const targetW = Math.round(width * dpr);
    const targetH = Math.round(height * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const frame = computeFireworksFrame(elapsedMs, width, height, reducedMotion);
    drawFireworksFrame(ctx, frame, width, height);
  }, [elapsedMs, viewport.width, viewport.height, reducedMotion]);

  return <canvas ref={canvasRef} className="rc-fireworks-canvas" aria-hidden />;
}
