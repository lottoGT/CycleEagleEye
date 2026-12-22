import { expect, it } from 'vitest';
import { facadeDetails, roofAddition, shopFront } from './housingDetails.js';

it('三種透天依座標種子加蓋約四成，出簷也避開水塔與太陽能板', () => {
  for (const id of ['townhouse-classic', 'townhouse-balcony', 'townhouse-corner']) {
    const samples = Array.from({ length: 1000 }, (_, i) => roofAddition(id, i));
    expect(samples).toEqual(samples.map((_, i) => roofAddition(id, i)));
    expect(samples.filter(Boolean).length).toBeCloseTo(400, -2);
    const r = samples.find(Boolean)!;
    if (id === 'townhouse-classic') expect(r.z + r.depth / 2).toBeLessThan(1.65 - 0.36);
    if (id === 'townhouse-corner') {
      expect(r.x + r.width / 2).toBeLessThan(1.7 - 0.36);
      expect(r.z + r.depth / 2).toBeLessThan(1.05 - 0.45 - 0.17);
    }
  }
  expect(roofAddition('apartment-building', 1)).toBeNull();
});

it('立面配置可重現，鐵窗只選部分窗戶，每棟 0–3 台且無重複掛點', () => {
  for (const id of ['townhouse-classic', 'townhouse-balcony', 'townhouse-corner', 'apartment-building']) {
    const samples = Array.from({ length: 64 }, (_, i) => facadeDetails(id, i));
    expect(samples).toEqual(samples.map((_, i) => facadeDetails(id, i)));
    expect(new Set(samples.map(s => s.units.length))).toEqual(new Set([0, 1, 2, 3]));
    expect(new Set(samples.map(s => s.grilles.length)).size).toBeGreaterThan(1);
    for (const { units } of samples) {
      expect(new Set(units.map(u => JSON.stringify(u))).size).toBe(units.length);
    }
  }
  expect(facadeDetails('gas-station', 1)).toEqual({ grilles: [], units: [] });
});

it('市區透天限定 0–4 台機車及單字招牌，路面不足時不放', () => {
  const clear = () => ({ distanceSq: 100, y: 0 });
  const id = 'townhouse-classic';
  const samples = Array.from({ length: 128 }, (_, i) => shopFront(id, i, true, clear));
  expect(samples).toEqual(samples.map((_, i) => shopFront(id, i, true, clear)));
  expect(new Set(samples.map(s => s.scooters.length))).toEqual(new Set([0, 1, 2, 3, 4]));
  expect(new Set(samples.map(s => s.sign?.word))).toEqual(new Set([undefined, '麵', '冰', '藥', '茶']));
  const empty = { sign: null, scooters: [] };
  for (let i = 0; i < 16; i++) {
    expect(shopFront(id, i, false, clear)).toEqual(empty);
    expect(shopFront('apartment-building', i, true, clear)).toEqual(empty);
    expect(shopFront(id, i, true, () => ({ distanceSq: 25, y: 0 }))).toEqual(empty);
  }
});
