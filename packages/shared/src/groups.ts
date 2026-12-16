/**
 * 依路線里程或地理距離自動分組。
 * - computeGroups（route 模式）：相鄰兩位車手里程差超過 splitGapM 就拆組。
 * - computeGeoGroups（free 模式）：彼此直線距離 <= splitGapM 的連成同一組（單一連結分群）。
 *
 * 共用標籤規則：
 * - 人數最多的一組是「主集團」（同樣多時取最前面那組）。
 * - 主集團前面：最前面一組是「領先集團」，其餘是「追趕集團」（多組時加編號）。
 * - 主集團後面：「落後集團」（多組時加編號）。
 * - 只有一組時就只是「主集團」，不會有「領先」。
 * id 依前後順序為 g1、g2…，只在同一份快照內有意義；前端要追蹤集團請比對 riderIds。
 */
import type { RiderGroup } from './schemas.js';
import { GROUP_SPLIT_GAP_M } from './api.js';
import { haversineM } from './geo.js';

export interface GroupInput {
  riderId: string;
  routeDistM: number;
}

export interface GeoGroupInput {
  riderId: string;
  lat: number;
  lng: number;
  riddenM: number | null;
}

export const GROUP_LABELS = {
  lead: '領先集團',
  chase: '追趕集團',
  main: '主集團',
  behind: '落後集團',
} as const;

interface RawCluster {
  riderIds: string[];
  leadDistM: number;
  gapToAheadM: number;
}

function finalizeGroups(clusters: readonly RawCluster[]): RiderGroup[] {
  if (clusters.length === 0) return [];
  let mainIdx = 0;
  clusters.forEach((c, i) => {
    if (c.riderIds.length > (clusters[mainIdx] as RawCluster).riderIds.length) mainIdx = i;
  });

  const chaseCount = Math.max(0, mainIdx - 1);
  const behindCount = clusters.length - 1 - mainIdx;
  const numbered = (base: string, n: number, total: number) => (total > 1 ? `${base} ${n}` : base);

  return clusters.map((c, i) => {
    let label: string;
    if (i === mainIdx) label = GROUP_LABELS.main;
    else if (i === 0) label = GROUP_LABELS.lead;
    else if (i < mainIdx) label = numbered(GROUP_LABELS.chase, i, chaseCount);
    else label = numbered(GROUP_LABELS.behind, i - mainIdx, behindCount);
    return {
      id: `g${i + 1}`,
      label,
      riderIds: c.riderIds,
      leadRouteDistM: c.leadDistM,
      gapToAheadM: Math.round(c.gapToAheadM * 10) / 10,
    };
  });
}

export function computeGroups(
  riders: readonly GroupInput[],
  splitGapM: number = GROUP_SPLIT_GAP_M,
): RiderGroup[] {
  if (riders.length === 0) return [];
  const sorted = [...riders].sort((a, b) => b.routeDistM - a.routeDistM);

  const clusters: { members: GroupInput[]; gapToAheadM: number }[] = [];
  let current = { members: [sorted[0] as GroupInput], gapToAheadM: 0 };
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1] as GroupInput;
    const cur = sorted[i] as GroupInput;
    const gap = prev.routeDistM - cur.routeDistM;
    if (gap > splitGapM) {
      clusters.push(current);
      current = { members: [cur], gapToAheadM: gap };
    } else {
      current.members.push(cur);
    }
  }
  clusters.push(current);

  return finalizeGroups(
    clusters.map((c) => ({
      riderIds: c.members.map((m) => m.riderId),
      leadDistM: (c.members[0] as GroupInput).routeDistM,
      gapToAheadM: c.gapToAheadM,
    })),
  );
}

function compareGeoMember(a: GeoGroupInput, b: GeoGroupInput): number {
  const ra = a.riddenM ?? Number.NEGATIVE_INFINITY;
  const rb = b.riddenM ?? Number.NEGATIVE_INFINITY;
  if (rb !== ra) return rb - ra;
  return a.riderId.localeCompare(b.riderId);
}

function minPairDistanceM(a: readonly GeoGroupInput[], b: readonly GeoGroupInput[]): number {
  let min = Number.POSITIVE_INFINITY;
  for (const x of a) {
    for (const y of b) {
      const d = haversineM(x, y);
      if (d < min) min = d;
    }
  }
  return Number.isFinite(min) ? min : 0;
}

/**
 * 自由騎地理分組：彼此直線距離 <= splitGapM 的連成同一組（單一連結分群）。
 * 組內與組間依 riddenM 由大到小排序；gapToAheadM 為和前一組最近兩人的直線距離。
 */
export function computeGeoGroups(
  riders: readonly GeoGroupInput[],
  splitGapM: number = GROUP_SPLIT_GAP_M,
): RiderGroup[] {
  if (riders.length === 0) return [];

  const n = riders.length;
  const visited = new Uint8Array(n);
  const components: GeoGroupInput[][] = [];

  for (let i = 0; i < n; i++) {
    if (visited[i]) continue;
    visited[i] = 1;
    const queue = [i];
    const members: GeoGroupInput[] = [];
    while (queue.length > 0) {
      const idx = queue.pop() as number;
      const cur = riders[idx] as GeoGroupInput;
      members.push(cur);
      for (let j = 0; j < n; j++) {
        if (visited[j]) continue;
        if (haversineM(cur, riders[j] as GeoGroupInput) <= splitGapM) {
          visited[j] = 1;
          queue.push(j);
        }
      }
    }
    members.sort(compareGeoMember);
    components.push(members);
  }

  components.sort((a, b) => compareGeoMember(a[0] as GeoGroupInput, b[0] as GeoGroupInput));

  return finalizeGroups(
    components.map((members, i) => ({
      riderIds: members.map((m) => m.riderId),
      leadDistM: (members[0] as GeoGroupInput).riddenM ?? 0,
      gapToAheadM: i === 0 ? 0 : minPairDistanceM(components[i - 1] as GeoGroupInput[], members),
    })),
  );
}

/** 即時分組已由遲滯決定成員，沿用分組命名並用當下的位置重算團距。各團及成員已依名次排序。 */
export function describeLiveGroups(
  clusters: readonly (GeoGroupInput & { routeDistM: number | null })[][],
  mode: 'free' | 'route',
): RiderGroup[] {
  return finalizeGroups(clusters.map((members, i) => {
    const first = members[0]!;
    const ahead = clusters[i - 1];
    const prev = ahead?.at(-1);
    return {
      riderIds: members.map(s => s.riderId),
      leadDistM: (mode === 'route' ? first.routeDistM : first.riddenM) ?? 0,
      gapToAheadM: !ahead ? 0
        : mode === 'route' && prev?.routeDistM != null && first.routeDistM != null
          ? Math.max(0, prev.routeDistM - first.routeDistM)
          : minPairDistanceM(ahead, members),
    };
  }));
}
