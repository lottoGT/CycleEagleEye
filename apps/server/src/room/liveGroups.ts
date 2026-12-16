import { describeLiveGroups, haversineM, type RankingMode, type RiderState } from '@cgel/shared';
import { POSITION_MAX_AGE_MS } from '../../../../packages/shared/src/liveSnapshot.js';

interface Pair {
  together: boolean;
  streak: number;
  sample: string;
}

/** 每對車手獨立計數。只在其中一人有新定位時累計，心跳、輪詢及同一份廣播的不同身分都不算。 */
export class LiveGroups {
  private pairs = new Map<string, Pair>();

  update(states: RiderState[], mode: RankingMode, now: number, commit: boolean) {
    const active = states.filter(s => s.online && now - s.lastSeenAt <= POSITION_MAX_AGE_MS);
    const next = new Map<string, Pair>();
    const parent = active.map((_, i) => i);
    const root = (i: number) => {
      while (i !== parent[i]) i = parent[i]!;
      return i;
    };
    for (let i = 0; i < active.length; i++) {
      for (let j = i + 1; j < active.length; j++) {
        const a = active[i]!, b = active[j]!;
        const [x, y] = a.riderId < b.riderId ? [a, b] : [b, a];
        // 長度前綴可區分任意 id，避免每次廣播為所有配對做 JSON 序列化。
        const key = `${x.riderId.length}:${x.riderId}${y.riderId}`;
        const sample = `${x.lastSeenAt}:${y.lastSeenAt}`;
        // 有共同路線時沿用觀戰室的 100 m，避免髮夾彎兩側誤合團。離開路線後看實際距離。
        const close = mode === 'route' && a.routeDistM !== null && b.routeDistM !== null
          ? Math.abs(a.routeDistM - b.routeDistM) <= 100
          : haversineM(a, b) < 150;
        const prev = this.pairs.get(key);
        let pair = prev ?? { together: close, sample, streak: 0 };
        if (prev && prev.sample !== sample) {
          const streak = close === prev.together ? 0 : prev.streak + 1;
          pair = streak >= 3 ? { together: close, sample, streak: 0 }
            : { together: prev.together, sample, streak };
        }
        next.set(key, pair);
        if (pair.together) parent[root(j)] = root(i);
      }
    }
    if (commit) this.pairs = next;
    const clusters = new Map<number, RiderState[]>();
    active.forEach((s, i) => {
      const id = root(i);
      const members = clusters.get(id) ?? [];
      members.push(s);
      clusters.set(id, members);
    });
    // 單獨離開路線者保留最後名次，但不建立虛構的路線集團。
    return describeLiveGroups([...clusters.values()].filter(g =>
      mode === 'free' || g.length > 1 || g[0]!.routeDistM !== null), mode);
  }
}
