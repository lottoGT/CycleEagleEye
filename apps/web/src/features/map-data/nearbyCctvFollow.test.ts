import { describe, expect, it } from 'vitest';
import { haversineM, type LatLng } from '@cgel/shared';
import {
  NEARBY_CCTV_MIN_INTERVAL_MS,
  NEARBY_CCTV_MIN_MOVE_M,
  formatNearbyDistance,
  initialNearbyCctvFollow,
  stepNearbyCctvFollow,
  type FollowedRiderTarget,
} from './nearbyCctvFollow.js';

/** 從起點往北移動約 meters 公尺（每度緯度約 111,195 m） */
function moveNorth(origin: LatLng, meters: number): LatLng {
  return { lat: origin.lat + meters / 111_195, lng: origin.lng };
}

const ORIGIN: LatLng = { lat: 24.137219, lng: 121.276621 };

const rider = (riderId: string, pos: LatLng | null, name = riderId): FollowedRiderTarget => ({
  riderId,
  name,
  pos,
});

describe('stepNearbyCctvFollow', () => {
  it('第一次關注有位置的車手時立刻查詢', () => {
    const s0 = initialNearbyCctvFollow();
    const r1 = stepNearbyCctvFollow(s0, rider('r1', ORIGIN, '小明'), 1000);
    expect(r1.decision).toEqual({
      action: 'fetch',
      reason: 'initial',
      riderId: 'r1',
      pos: ORIGIN,
    });
    expect(r1.state.lastQuery).toEqual({ riderId: 'r1', pos: ORIGIN, queriedAt: 1000 });
  });

  it('車手移動未超過 500 m 時即使超過 30 秒也不再查詢', () => {
    const s1 = stepNearbyCctvFollow(initialNearbyCctvFollow(), rider('r1', ORIGIN), 0).state;
    const p450 = moveNorth(ORIGIN, 450);
    expect(haversineM(ORIGIN, p450)).toBeLessThan(NEARBY_CCTV_MIN_MOVE_M);

    const r2 = stepNearbyCctvFollow(s1, rider('r1', p450), NEARBY_CCTV_MIN_INTERVAL_MS + 60_000);
    expect(r2.decision).toEqual({ action: 'idle', reason: 'within_distance', retryAfterMs: null });
    expect(r2.state).toBe(s1);
  });

  it('車手移動超過 500 m 但未滿 30 秒不重查，並回傳剩餘冷卻時間', () => {
    const s1 = stepNearbyCctvFollow(initialNearbyCctvFollow(), rider('r1', ORIGIN), 10_000).state;
    const p600 = moveNorth(ORIGIN, 600);
    expect(haversineM(ORIGIN, p600)).toBeGreaterThan(NEARBY_CCTV_MIN_MOVE_M);

    const r2 = stepNearbyCctvFollow(s1, rider('r1', p600), 22_000);
    expect(r2.decision).toEqual({ action: 'idle', reason: 'cooldown', retryAfterMs: 18_000 });
    expect(r2.state).toBe(s1);
  });

  it('車手移動超過 500 m 且滿 30 秒才再查，之後以新查詢點重新計算', () => {
    const s1 = stepNearbyCctvFollow(initialNearbyCctvFollow(), rider('r1', ORIGIN), 10_000).state;
    const p600 = moveNorth(ORIGIN, 600);

    // 剛好滿 30 秒 → 重查
    const r2 = stepNearbyCctvFollow(s1, rider('r1', p600), 40_000);
    expect(r2.decision).toEqual({ action: 'fetch', reason: 'moved', riderId: 'r1', pos: p600 });
    expect(r2.state.lastQuery).toEqual({ riderId: 'r1', pos: p600, queriedAt: 40_000 });

    // 從新查詢點再移動 200 m（距起點 800 m，但距上次查詢點僅 200 m）→ 不查
    const p800 = moveNorth(ORIGIN, 800);
    const r3 = stepNearbyCctvFollow(r2.state, rider('r1', p800), 100_000);
    expect(r3.decision).toEqual({ action: 'idle', reason: 'within_distance', retryAfterMs: null });

    // 從新查詢點移動超過 500 m 且滿 30 秒 → 再查
    const p1200 = moveNorth(ORIGIN, 1200);
    const r4 = stepNearbyCctvFollow(r3.state, rider('r1', p1200), 100_000);
    expect(r4.decision).toEqual({ action: 'fetch', reason: 'moved', riderId: 'r1', pos: p1200 });
  });

  it('換關注對象時立刻查，不受 500 m 與 30 秒限制', () => {
    const s1 = stepNearbyCctvFollow(initialNearbyCctvFollow(), rider('r1', ORIGIN), 10_000).state;
    const nearPos = moveNorth(ORIGIN, 10);

    const r2 = stepNearbyCctvFollow(s1, rider('r2', nearPos), 11_000);
    expect(r2.decision).toEqual({ action: 'fetch', reason: 'switched', riderId: 'r2', pos: nearPos });
    expect(r2.state.lastQuery).toEqual({ riderId: 'r2', pos: nearPos, queriedAt: 11_000 });
  });

  it('取消關注時回傳 close 並清除紀錄，再次關注同一位車手時立刻查', () => {
    const s1 = stepNearbyCctvFollow(initialNearbyCctvFollow(), rider('r1', ORIGIN), 10_000).state;
    const rClose = stepNearbyCctvFollow(s1, null, 12_000);
    expect(rClose.decision).toEqual({ action: 'close' });
    expect(rClose.state.lastQuery).toBeNull();

    const rAgain = stepNearbyCctvFollow(rClose.state, rider('r1', ORIGIN), 15_000);
    expect(rAgain.decision).toEqual({ action: 'fetch', reason: 'initial', riderId: 'r1', pos: ORIGIN });
  });

  it('沒有位置（車手還沒回報）時不查，收到位置後立刻查', () => {
    const s0 = initialNearbyCctvFollow();
    const r1 = stepNearbyCctvFollow(s0, rider('r1', null), 1000);
    expect(r1.decision).toEqual({ action: 'idle', reason: 'no_position', retryAfterMs: null });
    expect(r1.state.lastQuery).toBeNull();

    // 之後車手回報位置 → 立刻查
    const r2 = stepNearbyCctvFollow(r1.state, rider('r1', ORIGIN), 2000);
    expect(r2.decision).toEqual({ action: 'fetch', reason: 'initial', riderId: 'r1', pos: ORIGIN });

    // 從有位置的 r1 換成沒位置的 r2 → 不查且清除 r1 紀錄
    const r3 = stepNearbyCctvFollow(r2.state, rider('r2', null), 3000);
    expect(r3.decision).toEqual({ action: 'idle', reason: 'no_position', retryAfterMs: null });
    expect(r3.state.lastQuery).toBeNull();

    // r2 回報位置 → 立刻查
    const r4 = stepNearbyCctvFollow(r3.state, rider('r2', ORIGIN), 4000);
    expect(r4.decision).toEqual({ action: 'fetch', reason: 'initial', riderId: 'r2', pos: ORIGIN });
  });

  it('處理完整位置序列：移動、冷卻到期、換人與取消關注', () => {
    const seq: Array<{ target: FollowedRiderTarget | null; now: number }> = [
      { target: rider('a', null), now: 0 }, // 沒位置不查
      { target: rider('a', ORIGIN), now: 1_000 }, // 首次有位置 → 查
      { target: rider('a', moveNorth(ORIGIN, 300)), now: 5_000 }, // < 500 m → 不查
      { target: rider('a', moveNorth(ORIGIN, 700)), now: 15_000 }, // > 500 m 但 < 30 s → 不查
      { target: rider('a', moveNorth(ORIGIN, 700)), now: 31_000 }, // 滿 30 s 且 > 500 m → 查
      { target: rider('b', moveNorth(ORIGIN, 710)), now: 35_000 }, // 換人 → 立刻查
      { target: null, now: 36_000 }, // 取消關注 → 收起
    ];

    let state = initialNearbyCctvFollow();
    const actions: string[] = [];
    for (const item of seq) {
      const next = stepNearbyCctvFollow(state, item.target, item.now);
      state = next.state;
      actions.push(next.decision.action === 'fetch' ? `fetch:${next.decision.reason}:${next.decision.riderId}` : next.decision.action);
    }

    expect(actions).toEqual([
      'idle',
      'fetch:initial:a',
      'idle',
      'idle',
      'fetch:moved:a',
      'fetch:switched:b',
      'close',
    ]);
  });
});

describe('formatNearbyDistance', () => {
  it('小於 1 公里顯示公尺，以上顯示公里', () => {
    expect(formatNearbyDistance(0)).toBe('0 m');
    expect(formatNearbyDistance(423.6)).toBe('424 m');
    expect(formatNearbyDistance(999)).toBe('999 m');
    expect(formatNearbyDistance(1000)).toBe('1.0 km');
    expect(formatNearbyDistance(2480)).toBe('2.5 km');
  });
});
