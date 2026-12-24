import fs from 'node:fs';
import path from 'node:path';
import { openDb } from '../../server/src/db.js';
import { KvCache } from '../../server/src/mapdata/http.js';
import { OverpassService } from '../../server/src/mapdata/overpass.js';

export const cases = {
  A: [
    '東河到成功',
    1,
    '22.95,121.28,23.12,121.41',
    '^台?11$',
    [
      [22.972, 121.303],
      [23.098, 121.38],
    ],
  ],
  B: [
    '楠西經大埔到中埔',
    8,
    '23.16,120.47,23.46,120.69',
    '^台?3$',
    [
      [23.177, 120.49],
      [23.396, 120.512],
    ],
  ],
  C: [
    '日月潭東岸',
    3,
    '23.79,120.86,23.9,120.96',
    '^台?21甲$',
    [
      [23.87, 120.92],
      [23.81, 120.88],
    ],
  ],
  D: [
    '仰德大道往返',
    20,
    '25.09,121.52,25.16,121.58',
    '仰德大道',
    [
      [25.099, 121.532],
      [25.14, 121.546],
    ],
  ],
} as const;

const root = process.argv[2]!;
if (!path.isAbsolute(root)) throw Error('absolute output directory required');
export const work = path.join(root, 'work');
fs.mkdirSync(work, { recursive: true });
export const db = openDb(path.join(work, 'osm.sqlite'));
export const cache = new KvCache(db);
export const osm = new OverpassService({
  cache,
  fetchImpl: async (url, init) => {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    return fetch(url, init);
  },
});
export type Key = keyof typeof cases;
export type Raw = {
  remark?: string;
  elements: (
    | { type: 'node'; id: number; lat: number; lon: number }
    | { type: 'way'; id: number; nodes: number[]; tags: Record<string, string> }
  )[];
};
export async function roads(key: Key) {
  const [, , box, filter] = cases[key];
  const q = `[out:json][timeout:30];way["highway"]["${key === 'D' ? 'name' : 'ref'}"~"${filter}"](${box});out body;>;out skel qt;`;
  const old = cache.get<Raw>(q);
  if (old) return old.value;
  const raw = await osm.fetchJson<Raw>(q, { retries: 2 });
  if (!raw.elements.length) throw Error('No ways ' + key);
  cache.set(q, raw, Date.now());
  return raw;
}

export async function geometry(key: Key) {
  const { elements } = await roads(key);
  const nodes = new Map<number, { lat: number; lng: number }>();
  const adj = new Map<number, number[]>();
  for (const el of elements) {
    if (el.type === 'node') nodes.set(el.id, { lat: el.lat, lng: el.lon });
    else if (!el.tags.highway?.startsWith('motorway') && el.tags.ref) {
      el.nodes.forEach((id, i) => {
        if (!adj.has(id)) adj.set(id, []);
        if (i > 0) {
          const prev = el.nodes[i - 1]!;
          adj.get(prev)!.push(id);
          adj.get(id)!.push(prev);
        }
      });
    }
  }
  const [start, end] = cases[key][4].map(([lat, lng]) => {
    const d = (id: number) => Math.hypot(nodes.get(id)!.lat - lat, (nodes.get(id)!.lng - lng) * 0.92);
    return [...adj.keys()].reduce((a, b) => (d(a) < d(b) ? a : b));
  });
  const dist = new Map([[start!, 0]]);
  const prev = new Map<number, number>();
  const queue = new Set([start!]);
  while (queue.size) {
    const id = [...queue].reduce((a, b) => (dist.get(a)! < dist.get(b)! ? a : b));
    queue.delete(id);
    if (id === end) break;
    for (const other of adj.get(id)!) {
      const a = nodes.get(id)!,
        b = nodes.get(other)!;
      const cost = dist.get(id)! + Math.hypot((a.lat - b.lat) * 111320, (a.lng - b.lng) * 101800);
      if (cost >= (dist.get(other) ?? Infinity)) continue;
      dist.set(other, cost);
      prev.set(other, id);
      queue.add(other);
    }
  }
  if (!prev.has(end!)) throw Error('Disconnected OSM ' + key);
  const chain = [];
  for (let id = end; id !== undefined; id = prev.get(id)) chain.push(nodes.get(id)!);
  chain.reverse();
  if (key === 'D') chain.push(...chain.slice(0, -1).reverse());
  return chain;
}
