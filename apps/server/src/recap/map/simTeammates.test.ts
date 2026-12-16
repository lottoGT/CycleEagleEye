/**
 * 模擬隊友產生器的測試（T-20261202-01 C）。產生器是測試工具（apps/server/scripts/lib/simTeammates.ts），
 * 測試放這裡是因為 vitest 只掃 apps/*\/src；用合成軌跡（不含任何真實座標）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { SIM_ROLES, SIM_TEAMMATE_NOTICE, seededRng, simTeammateName, simulateTeammates, type SimPoint } from '../../../scripts/lib/simTeammates.js';

const M_LAT = 111_320;

/** 合成主軌跡：3 小時、每 2 秒一點、約 7 m/s 朝東北慢慢彎，海拔起伏三次（總爬升約 900 m） */
function syntheticMain(opts: { sensors: boolean }): SimPoint[] {
  const out: SimPoint[] = [];
  const lat0 = 24;
  const lng0 = 121;
  const kx = Math.cos((lat0 * Math.PI) / 180) * M_LAT;
  let x = 0;
  let y = 0;
  const t0 = Date.UTC(2026, 0, 1, 0, 0, 0);
  const n = 5400;
  for (let i = 0; i < n; i++) {
    const t = i * 2;
    const theta = 0.5 + 0.3 * Math.sin(t / 3000);
    if (i > 0) {
      x += 14 * Math.cos(theta);
      y += 14 * Math.sin(theta);
    }
    out.push({
      lat: lat0 + y / M_LAT,
      lng: lng0 + x / kx,
      eleM: 200 + 150 * Math.sin((2 * Math.PI * 3 * i) / n - Math.PI / 2) + 150,
      ts: t0 + t * 1000,
      hr: opts.sensors ? 140 + 10 * Math.sin(t / 600) : null,
      power: opts.sensors ? 200 + 40 * Math.sin(t / 400) : null,
      cad: opts.sensors ? 85 : null,
    });
  }
  return out;
}

/** 點投影到主軌跡折線上，回傳該處對應的「主軌跡時間」（毫秒）與垂直距離（公尺） */
function projectTime(main: readonly SimPoint[], p: { lat: number; lng: number }, from = 0): { tMs: number; offM: number; idx: number } {
  const kx = Math.cos((main[0]!.lat * Math.PI) / 180) * M_LAT;
  let best = { tMs: 0, offM: Infinity, idx: 0 };
  for (let i = Math.max(0, from); i < main.length - 1; i++) {
    const ax = (main[i]!.lng - p.lng) * kx;
    const ay = (main[i]!.lat - p.lat) * M_LAT;
    const bx = (main[i + 1]!.lng - p.lng) * kx;
    const by = (main[i + 1]!.lat - p.lat) * M_LAT;
    const dx = bx - ax;
    const dy = by - ay;
    const l2 = dx * dx + dy * dy;
    const f = l2 === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l2));
    const off = Math.hypot(ax + dx * f, ay + dy * f);
    if (off < best.offM) best = { tMs: main[i]!.ts + (main[i + 1]!.ts - main[i]!.ts) * f, offM: off, idx: i };
  }
  return best;
}

/** 隊友在時間 ts 比主軌跡「落後」幾秒（> 0 落後、< 0 領先） */
const lagS = (main: readonly SimPoint[], mate: readonly SimPoint[], k: number) => {
  const p = mate[k]!;
  return (p.ts - projectTime(main, p).tMs) / 1000;
};

const main = syntheticMain({ sensors: true });
const mates = simulateTeammates(main, 4);
const at = (mate: readonly SimPoint[], frac: number) => Math.floor((mate.length - 1) * frac);

describe('名字與標示', () => {
  it('名字固定為「測試隊友A、B、C、D」，超過 26 位接 AA', () => {
    expect(mates.map((m) => m.name)).toEqual(['測試隊友A', '測試隊友B', '測試隊友C', '測試隊友D']);
    expect(simTeammateName(25)).toBe('測試隊友Z');
    expect(simTeammateName(26)).toBe('測試隊友AA');
    expect(simTeammateName(27)).toBe('測試隊友AB');
  });
  it('標示文字是「模擬，僅供測試」', () => {
    expect(SIM_TEAMMATE_NOTICE).toBe('模擬，僅供測試');
  });
  it('角色依序為 跟團、爬坡掉隊、突圍、停車補給、兩人一組突圍 ×2、長時間落後、早到終點，超過 8 位再輪替', () => {
    expect(SIM_ROLES).toEqual(['group', 'dropper', 'attacker', 'stopper', 'duo', 'duo', 'straggler', 'early']);
    expect(mates.map((m) => m.role)).toEqual(['group', 'dropper', 'attacker', 'stopper']);
    expect(simulateTeammates(main, 10).map((m) => m.role)).toEqual([...SIM_ROLES, 'group', 'dropper']);
  });
  it('8 位的名字是測試隊友A 到 測試隊友H，前 4 位與只產生 4 位時完全一樣', () => {
    const eight = simulateTeammates(main, 8);
    expect(eight.map((m) => m.name)).toEqual(['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'].map((c) => `測試隊友${c}`));
    expect(eight.slice(0, 4)).toEqual(mates);
  });
  it('N ≤ 0 回空陣列；主軌跡點數太少會丟錯', () => {
    expect(simulateTeammates(main, 0)).toEqual([]);
    expect(simulateTeammates(main, -2)).toEqual([]);
    expect(() => simulateTeammates(main.slice(0, 10), 2)).toThrow();
  });
});

describe('固定種子', () => {
  it('同一份主軌跡、同樣人數，每次結果完全一樣', () => {
    expect(simulateTeammates(main, 4)).toEqual(mates);
  });
  it('換種子結果不同；前面的隊友不受人數影響', () => {
    expect(simulateTeammates(main, 4, 1)).not.toEqual(mates);
    expect(simulateTeammates(main, 2).map((m) => m.points)).toEqual(mates.slice(0, 2).map((m) => m.points));
  });
  it('seededRng 可重現且在 [0,1)', () => {
    const a = seededRng(7);
    const b = seededRng(7);
    for (let i = 0; i < 50; i++) {
      const v = a();
      expect(v).toBe(b());
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });
});

describe('每位隊友的時間與位置', () => {
  it('時間嚴格遞增，座標是有限數', () => {
    for (const m of mates) {
      for (let i = 1; i < m.points.length; i++) expect(m.points[i]!.ts).toBeGreaterThan(m.points[i - 1]!.ts);
      for (const p of m.points) {
        expect(Number.isFinite(p.lat)).toBe(true);
        expect(Number.isFinite(p.lng)).toBe(true);
      }
    }
  });
  it('全程都貼在主軌跡的路面上（左右偏移 ≤ 6 m）', () => {
    for (const m of mates) {
      for (let k = 200; k < m.points.length; k += 600) expect(projectTime(main, m.points[k]!).offM).toBeLessThan(6);
    }
  });
});

describe('角色行為', () => {
  it('A 跟團：落後 1–12 秒，左右偏移幾公尺', () => {
    const m = mates[0]!;
    for (let k = 300; k < m.points.length - 300; k += 700) {
      const lag = lagS(main, m.points, k);
      expect(lag).toBeGreaterThan(1);
      expect(lag).toBeLessThan(12);
    }
    const offs = m.points.filter((_, k) => k % 300 === 0).map((p) => projectTime(main, p).offM);
    expect(Math.max(...offs)).toBeGreaterThan(0.5);
    expect(Math.max(...offs)).toBeLessThan(6);
  });
  it('B 爬坡掉隊：落後越來越多、不會回頭，最後落後 4 分鐘以上', () => {
    const m = mates[1]!;
    const lags = [0.1, 0.3, 0.5, 0.7, 0.9].map((f) => lagS(main, m.points, at(m.points, f * 0.95)));
    for (let i = 1; i < lags.length; i++) expect(lags[i]!).toBeGreaterThan(lags[i - 1]! - 3);
    expect(lags[lags.length - 1]!).toBeGreaterThan(240);
    expect(lags[0]!).toBeLessThan(120);
  });
  it('B 比主車手晚到終點，而且被延長取樣到終點', () => {
    const m = mates[1]!;
    expect(m.points[m.points.length - 1]!.ts).toBeGreaterThan(main[main.length - 1]!.ts + 120_000);
    const last = m.points[m.points.length - 1]!;
    const end = main[main.length - 1]!;
    expect(Math.hypot((last.lat - end.lat) * M_LAT, (last.lng - end.lng) * M_LAT * Math.cos((24 * Math.PI) / 180))).toBeLessThan(8);
  });
  it('C 突圍：路程 40–50% 之間領先主車手 30 秒以上，之後被追回', () => {
    const m = mates[2]!;
    const lags: number[] = [];
    for (let k = 100; k < m.points.length - 100; k += 150) lags.push(lagS(main, m.points, k));
    expect(Math.min(...lags)).toBeLessThan(-30);
    const early = lagS(main, m.points, at(m.points, 0.2));
    const late = lagS(main, m.points, at(m.points, 0.8));
    expect(Math.abs(early)).toBeLessThan(15);
    expect(Math.abs(late)).toBeLessThan(15);
  });
  it('D 停車補給：位置完全不動 3 分鐘以上，之後落後 90 秒以上並慢慢追回', () => {
    const m = mates[3]!;
    let run = 1;
    let best = 1;
    for (let i = 1; i < m.points.length; i++) {
      const same = m.points[i]!.lat === m.points[i - 1]!.lat && m.points[i]!.lng === m.points[i - 1]!.lng;
      run = same ? run + 1 : 1;
      best = Math.max(best, run);
    }
    const stepS = (main[1]!.ts - main[0]!.ts) / 1000;
    expect(best * stepS).toBeGreaterThanOrEqual(170);
    const lagBefore = lagS(main, m.points, at(m.points, 0.3));
    const lagAfter = lagS(main, m.points, at(m.points, 0.75));
    expect(lagBefore).toBeLessThan(20);
    expect(lagAfter).toBeGreaterThan(80);
  });
});

describe('新情境（T-20261202-02）：兩人一組突圍、長時間落後、早到終點', () => {
  const eight = simulateTeammates(main, 8);
  const [E, F, G, Hm] = [eight[4]!, eight[5]!, eight[6]!, eight[7]!];
  it('E、F 兩人一組：同一段（路程 60–75%）一起領先主車手 90 秒以上，兩人相差 < 10 秒，之後被追回', () => {
    const mid = (m: typeof E) => at(m.points, 0.665);
    const le = lagS(main, E.points, mid(E));
    const lf = lagS(main, F.points, mid(F));
    expect(le).toBeLessThan(-90);
    expect(lf).toBeLessThan(-90);
    // 同一時刻比較兩人：找 F 在 E 那一點的時間附近
    const tE = E.points[mid(E)]!.ts;
    const kF = F.points.findIndex((p) => p.ts >= tE);
    expect(Math.abs(lagS(main, F.points, kF) - lagS(main, E.points, mid(E)))).toBeLessThan(10);
    expect(lagS(main, E.points, at(E.points, 0.9))).toBeGreaterThan(0);
    expect(lagS(main, F.points, at(F.points, 0.9))).toBeGreaterThan(0);
  });
  it('G 長時間落後：路程一半以後一直落後 10 分鐘以上，比主車手晚到', () => {
    for (const frac of [0.55, 0.7, 0.85]) expect(lagS(main, G.points, at(G.points, frac))).toBeGreaterThan(600);
    expect(G.points[G.points.length - 1]!.ts).toBeGreaterThan(main[main.length - 1]!.ts + 600_000);
  });
  it('H 早到：比主車手早 3 分鐘以上到終點，到了就不再送點；前段跟在集團附近', () => {
    expect(Math.abs(lagS(main, Hm.points, at(Hm.points, 0.1)))).toBeLessThan(15);
    const last = Hm.points[Hm.points.length - 1]!;
    expect(last.ts).toBeLessThan(main[main.length - 1]!.ts - 180_000);
    const end = main[main.length - 1]!;
    expect(Math.abs(last.lat - end.lat) * M_LAT).toBeLessThan(10);
  });
  it('全部 8 位都貼在主軌跡路面上（≤ 6 m）、時間遞增', () => {
    for (const m of eight) {
      for (let i = 1; i < m.points.length; i++) expect(m.points[i]!.ts).toBeGreaterThan(m.points[i - 1]!.ts);
      for (let k = 200; k < m.points.length; k += 700) expect(projectTime(main, m.points[k]!).offM).toBeLessThan(6);
    }
  });
});

describe('心率、功率、踏頻：主軌跡有才有，沒有就是 null', () => {
  it('主軌跡有感測資料時，隊友的值是合理範圍內的整數', () => {
    for (const m of mates) {
      const sample = m.points.filter((_, k) => k % 50 === 0);
      for (const p of sample) {
        expect(p.hr).not.toBeNull();
        expect(Number.isInteger(p.hr)).toBe(true);
        expect(p.hr!).toBeGreaterThanOrEqual(40);
        expect(p.hr!).toBeLessThanOrEqual(220);
        expect(p.power).not.toBeNull();
        expect(p.power!).toBeGreaterThanOrEqual(0);
      }
    }
  });
  it('停車時功率與踏頻為 0，心率比停車前低', () => {
    const m = mates[3]!;
    let i0 = -1;
    let i1 = -1;
    for (let i = 1; i < m.points.length; i++) {
      const same = m.points[i]!.lat === m.points[i - 1]!.lat && m.points[i]!.lng === m.points[i - 1]!.lng;
      if (same && i0 < 0) i0 = i - 1;
      if (same) i1 = i;
    }
    expect(i0).toBeGreaterThan(0);
    const mid = m.points[Math.floor((i0 + i1) / 2)]!;
    expect(mid.power).toBe(0);
    expect(mid.cad).toBe(0);
    expect(m.points[i1]!.hr!).toBeLessThan(m.points[Math.max(0, i0 - 5)]!.hr! - 10);
  });
  it('主軌跡沒有心率、功率、踏頻時，隊友全部是 null（不填假值）', () => {
    const bare = syntheticMain({ sensors: false });
    for (const m of simulateTeammates(bare, 8)) {
      for (const p of m.points) {
        expect(p.hr).toBeNull();
        expect(p.power).toBeNull();
        expect(p.cad).toBeNull();
      }
    }
  });
  it('主軌跡沒有海拔時，隊友海拔是 null；A 的功率與主軌跡同量級', () => {
    const noEle = syntheticMain({ sensors: true }).map((p) => ({ ...p, eleM: null }));
    for (const p of simulateTeammates(noEle, 2)[0]!.points.slice(0, 50)) expect(p.eleM).toBeNull();
    const a = mates[0]!.points.filter((_, k) => k % 100 === 0).map((p) => p.power!);
    const avg = a.reduce((s, v) => s + v, 0) / a.length;
    expect(avg).toBeGreaterThan(150);
    expect(avg).toBeLessThan(250);
  });
});

describe('只能是測試工具，不進產品', () => {
  it('apps/*/src 與 packages/*/src 的非測試程式不 import simTeammates', () => {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../..');
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.name === 'node_modules' || e.name === 'dist' || e.name.startsWith('.')) continue;
        const full = path.join(dir, e.name);
        if (e.isDirectory()) walk(full);
        else if (/\.(ts|tsx)$/.test(e.name) && !/\.test\.(ts|tsx)$/.test(e.name) && /simTeammates/.test(fs.readFileSync(full, 'utf8'))) offenders.push(path.relative(root, full));
      }
    };
    for (const group of ['apps', 'packages']) {
      for (const pkg of fs.readdirSync(path.join(root, group))) {
        const src = path.join(root, group, pkg, 'src');
        if (fs.existsSync(src)) walk(src);
      }
    }
    expect(offenders).toEqual([]);
  });
  it('只有 longride-from-gpx 這支測試腳本呼叫它', () => {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../..');
    const callers: string[] = [];
    const scripts = path.join(root, 'apps/server/scripts');
    for (const f of fs.readdirSync(scripts)) {
      if (f.endsWith('.ts') && /simTeammates/.test(fs.readFileSync(path.join(scripts, f), 'utf8'))) callers.push(f);
    }
    expect(callers).toEqual(['longride-from-gpx.ts']);
  });
});
