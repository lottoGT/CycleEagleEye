import { describe, expect, it } from 'vitest';
import { ANIMAL_ASSETS } from './index.js';
import {
  CAT_MAX_ESCAPE_M,
  CIVET_MAX_RADIUS_M,
  DOG_CHASE_MAX_M,
  DOG_CHASE_MIN_M,
  DOG_STAY_LUNGE_MAX_M,
  MYNA_MAX_RADIUS_M,
  MYNA_WIRE_HEIGHT_M,
  PIGEON_MAX_RADIUS_M,
  SQUIRREL_MAX_CLIMB_Y_M,
  SQUIRREL_WIRE_MAX_Z_M,
  catPose,
  civetPose,
  dogPose,
  macaquePose,
  mynaFlockPose,
  pigeonFlockPose,
  squirrelPose,
} from './behaviors.js';

const FPS = 30;

describe('animal behavior pure functions', () => {
  it('red-bellied squirrel: idle, tree-climb & wire-run react, bounded displacement, returns to origin, deterministic', () => {
    // 確定性檢查
    expect(squirrelPose(45, 30, FPS, 1)).toEqual(squirrelPose(45, 30, FPS, 1));
    expect(squirrelPose(50, 30, FPS, 2)).toEqual(squirrelPose(50, 30, FPS, 2));

    // Tree mode (seed = 1)
    const idleTree = squirrelPose(15, null, FPS, 1);
    expect(idleTree.mode).toBe('tree');
    expect(idleTree.phase).toBe('idle');
    expect(idleTree.position[0]).toBeCloseTo(0, 5);
    expect(idleTree.position[2]).toBeCloseTo(0, 5);

    const hop = squirrelPose(40, 30, FPS, 1);
    expect(hop.phase).toBe('hop');
    const climb = squirrelPose(70, 30, FPS, 1);
    expect(climb.phase).toBe('climb');
    expect(climb.position[1]).toBeGreaterThan(0.5);
    const perch = squirrelPose(100, 30, FPS, 1);
    expect(perch.phase).toBe('perch');
    expect(perch.position[1]).toBeGreaterThan(2.0);
    expect(perch.position[1]).toBeLessThanOrEqual(SQUIRREL_MAX_CLIMB_Y_M);

    // 全部時間上限檢查與回原位
    for (let f = 0; f <= 300; f += 5) {
      const p = squirrelPose(f, 30, FPS, 1);
      expect(p.position[1]).toBeGreaterThanOrEqual(0);
      expect(p.position[1]).toBeLessThanOrEqual(SQUIRREL_MAX_CLIMB_Y_M);
      expect(Math.hypot(p.position[0], p.position[2])).toBeLessThanOrEqual(1.6);
    }
    const returnedTree = squirrelPose(240, 30, FPS, 1);
    expect(returnedTree.phase).toBe('idle');
    expect(returnedTree.position[0]).toBeCloseTo(0, 5);
    expect(returnedTree.position[2]).toBeCloseTo(0, 5);

    // Wire mode (seed = 2, 2 % 3 === 2)
    const idleWire = squirrelPose(10, null, FPS, 2);
    expect(idleWire.mode).toBe('wire');
    expect(idleWire.phase).toBe('idle');
    const runWire = squirrelPose(55, 30, FPS, 2);
    expect(runWire.phase).toBe('wire-run');
    expect(runWire.position[2]).toBeGreaterThan(0.5);
    expect(runWire.position[2]).toBeLessThanOrEqual(SQUIRREL_WIRE_MAX_Z_M);
    const returnedWire = squirrelPose(240, 30, FPS, 2);
    expect(returnedWire.phase).toBe('idle');
    expect(returnedWire.position[2]).toBeCloseTo(0, 5);
  });

  it('formosan macaque: scratches in idle, stops & tracks passing rider on react, recovers cleanly, deterministic', () => {
    expect(macaquePose(60, 30, FPS, 2)).toEqual(macaquePose(60, 30, FPS, 2));

    const idleScratch = macaquePose(20, null, FPS, 2);
    expect(idleScratch.onGuardrail).toBe(true);
    expect(idleScratch.phase).toBe('idle-scratch');
    expect(idleScratch.rightArmRaise).toBeGreaterThan(0.8);

    // 反應時停止抓癢並轉頭從右後方追蹤到右前方
    const reactEarly = macaquePose(45, 30, FPS, 2);
    const reactLate = macaquePose(95, 30, FPS, 2);
    expect(reactEarly.phase).toBe('track-rider');
    expect(reactEarly.rightArmRaise).toBeLessThan(0.4);
    expect(reactEarly.headYaw).toBeGreaterThan(reactLate.headYaw);

    // 反應結束恢復閒置
    const afterRecover = macaquePose(210, 30, FPS, 2);
    expect(['idle-look', 'idle-scratch']).toContain(afterRecover.phase);
  });

  it('masked palm civet: strolls in idle, dashes into bush on react, bounded radius, returns to patrol, deterministic', () => {
    expect(civetPose(55, 30, FPS, 4)).toEqual(civetPose(55, 30, FPS, 4));

    const idle = civetPose(15, null, FPS, 4);
    expect(idle.phase).toBe('idle-stroll');
    expect(idle.position[0]).toBeCloseTo(0, 5);
    expect(idle.visibilityScale).toBe(1);

    const hidden = civetPose(90, 30, FPS, 4);
    expect(hidden.phase).toBe('hidden');
    expect(hidden.position[0]).toBeLessThan(-1.5);
    expect(hidden.crouch).toBeGreaterThan(0.8);
    expect(hidden.visibilityScale).toBeLessThan(0.5);

    for (let f = 0; f <= 300; f += 5) {
      const p = civetPose(f, 30, FPS, 4);
      expect(Math.hypot(p.position[0], p.position[2])).toBeLessThanOrEqual(CIVET_MAX_RADIUS_M);
    }

    const returned = civetPose(240, 30, FPS, 4);
    expect(returned.phase).toBe('idle-stroll');
    expect(returned.position[0]).toBeCloseTo(0, 5);
    expect(returned.visibilityScale).toBe(1);
  });

  it('stray cat: idle groom/loaf, startled arch-back jump, bounded flee & disappears, deterministic', () => {
    expect(catPose(42, 30, FPS, 1)).toEqual(catPose(42, 30, FPS, 1));

    const idleGroom = catPose(15, null, FPS, 1);
    expect(idleGroom.phase).toBe('idle-groom');
    expect(idleGroom.visible).toBe(true);
    expect(idleGroom.backArch).toBe(0);

    const idleLoaf = catPose(15, null, FPS, 2);
    expect(idleLoaf.phase).toBe('idle-loaf');
    expect(idleLoaf.loafAmount).toBe(1);

    // 嚇一跳＋弓背跳起
    const startled = catPose(37, 30, FPS, 1);
    expect(startled.phase).toBe('startled');
    expect(startled.backArch).toBeGreaterThan(0.6);
    expect(startled.position[1]).toBeGreaterThan(0.4);
    expect(startled.tailLift).toBeGreaterThan(0.7);

    // 逃跑位移嚴格不超過上限，之後消失隱藏
    for (let f = 30; f <= 400; f += 5) {
      const p = catPose(f, 30, FPS, 1);
      expect(Math.hypot(p.position[0], p.position[2])).toBeLessThanOrEqual(CAT_MAX_ESCAPE_M + 1e-6);
    }

    const gone = catPose(150, 30, FPS, 1);
    expect(gone.phase).toBe('hidden');
    expect(gone.visible).toBe(false);
    expect(gone.visibilityScale).toBe(0);
    // 很久以後也不會無限跑遠
    const farFuture = catPose(3000, 30, FPS, 1);
    expect(Math.hypot(farFuture.position[0], farFuture.position[2])).toBeLessThanOrEqual(
      CAT_MAX_ESCAPE_M + 1e-6,
    );
    expect(farFuture.visible).toBe(false);
  });

  it('stray dog: idle wag, barks with jaw & sound waves, ~1/3 chase 15-30m along +Z then return to origin, deterministic', () => {
    expect(dogPose(50, 30, FPS, 3)).toEqual(dogPose(50, 30, FPS, 3));

    // 確認約三分之一會追車（seed 1..9 應有 3 隻追車）
    let chaseCount = 0;
    for (let s = 1; s <= 9; s++) {
      const p = dogPose(0, null, FPS, s);
      if (p.willChase) chaseCount++;
      expect(p.chaseMaxM).toBeGreaterThanOrEqual(DOG_CHASE_MIN_M);
      expect(p.chaseMaxM).toBeLessThanOrEqual(DOG_CHASE_MAX_M);
    }
    expect(chaseCount).toBe(3);

    // 不追車的狗（seed = 1）：原地吠叫＋小幅前衝後回原位
    const stayIdle = dogPose(10, null, FPS, 1);
    expect(stayIdle.willChase).toBe(false);
    expect(stayIdle.isBarking).toBe(false);
    const stayBark = dogPose(40, 30, FPS, 1);
    expect(stayBark.phase).toBe('bark-stay');
    expect(stayBark.isBarking).toBe(true);
    expect(stayBark.barkWaveProgress).toBeGreaterThan(0);
    for (let f = 30; f <= 240; f += 5) {
      const p = dogPose(f, 30, FPS, 1);
      expect(p.position[2]).toBeLessThanOrEqual(DOG_STAY_LUNGE_MAX_M + 1e-6);
    }
    const stayBack = dogPose(210, 30, FPS, 1);
    expect(stayBack.phase).toBe('idle');
    expect(stayBack.position[2]).toBeCloseTo(0, 5);

    // 追車的狗（seed = 3）：吠叫並沿 +Z 追 15–28 m，再停下、走回原位
    const chaseDog = dogPose(0, null, FPS, 3);
    expect(chaseDog.willChase).toBe(true);
    let maxZ = 0;
    let sawBarking = false;
    let sawJawOpen = false;
    for (let f = 30; f <= 360; f += 2) {
      const p = dogPose(f, 30, FPS, 3);
      if (p.position[2] > maxZ) maxZ = p.position[2];
      if (p.isBarking && p.barkWaveProgress > 0) sawBarking = true;
      if (p.jawAngle > 0.35) sawJawOpen = true;
      expect(p.position[2]).toBeGreaterThanOrEqual(-1e-6);
      expect(p.position[2]).toBeLessThanOrEqual(chaseDog.chaseMaxM + 1e-6);
    }
    expect(sawBarking).toBe(true);
    expect(sawJawOpen).toBe(true);
    expect(maxZ).toBeGreaterThanOrEqual(DOG_CHASE_MIN_M - 0.2);
    expect(maxZ).toBeLessThanOrEqual(30);

    // 走回原位
    const returned = dogPose(360, 30, FPS, 3);
    expect(returned.phase).toBe('idle');
    expect(returned.position[0]).toBeCloseTo(0, 5);
    expect(returned.position[2]).toBeCloseTo(0, 5);
    expect(returned.isBarking).toBe(false);
  });

  it('pigeon flock: smooth bounded flight with seed-based count and flapping, deterministic', () => {
    expect(pigeonFlockPose(45, null, FPS, 5)).toEqual(pigeonFlockPose(45, null, FPS, 5));

    const p0 = pigeonFlockPose(0, null, FPS, 5);
    const p1 = pigeonFlockPose(1, null, FPS, 5);
    expect(p0.count).toBeGreaterThanOrEqual(4);
    expect(p0.count).toBeLessThanOrEqual(7);
    expect(p0.birds).toHaveLength(p0.count);

    // 路徑平滑（相鄰兩格位移很小）且有界
    for (let i = 0; i < p0.count; i++) {
      const a = p0.birds[i]!.position;
      const b = p1.birds[i]!.position;
      const stepDist = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
      expect(stepDist).toBeLessThan(0.5);
    }
    for (let f = 0; f <= 300; f += 15) {
      const pf = pigeonFlockPose(f, 60, FPS, 5);
      for (const b of pf.birds) {
        expect(Math.hypot(b.position[0], b.position[2])).toBeLessThanOrEqual(
          PIGEON_MAX_RADIUS_M + 1e-5,
        );
      }
    }
  });

  it('myna flock: 2-5 birds, supports wire perch + startled flight + return AND continuous sky flight, deterministic', () => {
    expect(mynaFlockPose(50, 30, FPS, 2)).toEqual(mynaFlockPose(50, 30, FPS, 2));

    for (let s = 1; s <= 12; s++) {
      const mf = mynaFlockPose(10, null, FPS, s);
      expect(mf.count).toBeGreaterThanOrEqual(2);
      expect(mf.count).toBeLessThanOrEqual(5);
      expect(mf.birds).toHaveLength(mf.count);
    }

    // Wire mode (seed = 2)
    const wireIdle = mynaFlockPose(10, null, FPS, 2);
    expect(wireIdle.mode).toBe('wire');
    expect(wireIdle.birds.every((b) => b.perched)).toBe(true);
    expect(wireIdle.birds.every((b) => b.position[1] >= MYNA_WIRE_HEIGHT_M - 0.01)).toBe(true);

    const wireReact = mynaFlockPose(80, 30, FPS, 2);
    expect(wireReact.birds.some((b) => !b.perched && b.position[1] > MYNA_WIRE_HEIGHT_M + 0.8)).toBe(
      true,
    );

    // 回落電線
    const wireReturn = mynaFlockPose(220, 30, FPS, 2);
    expect(wireReturn.birds.every((b) => b.perched)).toBe(true);

    // Fly mode (seed = 3)
    const flyMode = mynaFlockPose(40, null, FPS, 3);
    expect(flyMode.mode).toBe('fly');
    expect(flyMode.birds.every((b) => !b.perched)).toBe(true);
    for (const b of flyMode.birds) {
      expect(Math.hypot(b.position[0], b.position[2])).toBeLessThanOrEqual(
        MYNA_MAX_RADIUS_M + 1e-5,
      );
    }
  });
});

describe('ANIMAL_ASSETS registry metadata validation', () => {
  const KEBAB_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
  const VALID_ZONES = new Set(['mountain', 'urban', 'plain']);
  const BIRD_IDS = new Set(['pigeon-flock', 'myna-flock']);

  it('registers all 7 required animals with unique kebab-case ids, valid zones, dimensions, licenses and reactDistanceM', () => {
    expect(ANIMAL_ASSETS).toHaveLength(7);

    const ids = new Set<string>();
    for (const asset of ANIMAL_ASSETS) {
      expect(asset.id).toMatch(KEBAB_RE);
      expect(ids.has(asset.id)).toBe(false);
      ids.add(asset.id);

      expect(asset.kind).toBe('animal');
      expect(asset.nameZh.trim().length).toBeGreaterThan(0);

      expect(asset.zones.length).toBeGreaterThan(0);
      for (const z of asset.zones) {
        expect(VALID_ZONES.has(z)).toBe(true);
      }

      expect(asset.footprintM.width).toBeGreaterThan(0);
      expect(asset.footprintM.depth).toBeGreaterThan(0);
      expect(asset.heightM).toBeGreaterThan(0);

      // 非飛鳥類必有正值反應距離；飛鳥類可省略或為正值
      if (BIRD_IDS.has(asset.id)) {
        if (asset.reactDistanceM !== undefined) {
          expect(asset.reactDistanceM).toBeGreaterThan(0);
        }
      } else {
        expect(typeof asset.reactDistanceM).toBe('number');
        expect(asset.reactDistanceM).toBeGreaterThan(0);
      }

      expect(asset.license.source).toBe('procedural');
      expect(asset.license.url).toBeNull();
      expect(asset.license.license.trim().length).toBeGreaterThan(0);
      expect(Array.isArray(asset.license.references)).toBe(true);

      expect(typeof asset.Component).toBe('function');
    }

    // 確認各區分類對應任務卡規格
    const byId = new Map(ANIMAL_ASSETS.map((a) => [a.id, a]));
    expect(byId.get('red-bellied-squirrel')?.zones).toEqual(['mountain']);
    expect(byId.get('formosan-macaque')?.zones).toEqual(['mountain']);
    expect(byId.get('masked-palm-civet')?.zones).toEqual(['mountain']);
    expect(byId.get('stray-cat')?.zones).toEqual(['urban']);
    expect(byId.get('stray-dog')?.zones).toEqual(['urban']);
    expect(byId.get('pigeon-flock')?.zones).toEqual(['plain', 'urban']);
    expect(byId.get('myna-flock')?.zones).toEqual(['plain']);
  });
});

