/**
 * 打真正的本機 BRouter。引擎沒開時整組略過（不算失敗、也不算通過），
 * 開法：npm run brouter:start
 */
import { describe, expect, it } from 'vitest';
import { config } from '../config.js';
import { createBrouterClient } from './brouter.js';
import { createPlanner } from './planner.js';

async function brouterOnline(): Promise<boolean> {
  try {
    await fetch(`${config.brouterUrl}/`, { signal: AbortSignal.timeout(1500) });
    return true;
  } catch {
    return false;
  }
}

const online = await brouterOnline();
if (!online) console.warn(`[skip] BRouter 不在 ${config.brouterUrl}，略過真實路由測試`);

describe.skipIf(!online)('BRouter live', () => {
  it('plans Puli → Wuling on real roads with real elevation', { timeout: 120_000 }, async () => {
    const planner = createPlanner(createBrouterClient());
    const plan = await planner.plan(
      [
        { lat: 23.9665, lng: 120.9686, name: '埔里' },
        { lat: 24.1371, lng: 121.2758, name: '武嶺' },
      ],
      'fastbike',
    );
    console.info(
      `[live] 埔里→武嶺 ${(plan.distanceM / 1000).toFixed(1)} km，爬升 ${plan.ascentM} m，下降 ${plan.descentM} m，` +
        `最高 ${plan.maxEleM} m，${plan.points.length} 點`,
    );
    expect(plan.distanceM).toBeGreaterThan(45_000);
    expect(plan.distanceM).toBeLessThan(65_000);
    expect(plan.maxEleM).toBeGreaterThan(3000);
    expect(plan.ascentM).toBeGreaterThan(2500);
    expect(plan.points.every((p) => p.eleM !== null)).toBe(true);
  });

  it('fails instead of drawing a line when a pin is in the sea', { timeout: 60_000 }, async () => {
    const planner = createPlanner(createBrouterClient());
    await expect(
      planner.plan(
        [
          { lat: 25.0478, lng: 121.517 },
          { lat: 24.5, lng: 122.5 }, // 太平洋
        ],
        'fastbike',
      ),
    ).rejects.toMatchObject({ name: 'PlanFailure' });
  });
});
