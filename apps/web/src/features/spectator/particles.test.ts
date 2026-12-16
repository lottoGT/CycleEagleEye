import { describe, expect, it } from 'vitest';
import { burstTimes, rng, spawnBurst, spawnConfetti, stepParticles } from './particles.js';

describe('celebration particles', () => {
  it('is reproducible', () => {
    expect(spawnConfetti(rng(1), 5, 400)).toEqual(spawnConfetti(rng(1), 5, 400));
  });

  it('confetti falls and is removed below the screen', () => {
    let ps = spawnConfetti(rng(2), 50, 400);
    const y0 = ps[0]!.y;
    ps = stepParticles(ps, 0.5, 800);
    expect(ps[0]!.y).toBeGreaterThan(y0);
    for (let i = 0; i < 40; i++) ps = stepParticles(ps, 0.25, 800);
    expect(ps).toHaveLength(0);
  });

  it('a burst spreads out from its center and fades', () => {
    let ps = spawnBurst(rng(3), 200, 200, 40);
    ps = stepParticles(ps, 0.3, 800);
    const spread = Math.max(...ps.map((p) => Math.hypot(p.x - 200, p.y - 200)));
    expect(spread).toBeGreaterThan(30);
    ps = stepParticles(ps, 3, 800);
    expect(ps).toHaveLength(0);
  });

  it('schedules bursts inside the duration', () => {
    const t = burstTimes(3, 1);
    expect(t).toEqual([0.2, 1.2, 2.2]);
  });
});
