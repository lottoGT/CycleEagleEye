import { describe, expect, it } from 'vitest';
import { mainGroupFront, selectGlowSubject, SUBJECT_SWITCH_M, type SubjectCandidate } from './subject.js';

const r = (id: string, distM: number, active = true): SubjectCandidate => ({ id, distM, active });

describe('發光對象選擇：公版', () => {
  it('有指定領騎人且在路上：跟領騎人（即使不是最前面）', () => {
    const c = selectGlowSubject({ riderId: null, leaderRiderId: 'B', riders: [r('A', 1020), r('B', 1000), r('C', 990)] });
    expect(c).toEqual({ riderId: 'B', reason: 'leader' });
  });

  it('沒指定領騎人：跟主集團最前面那位（不是離群的第一名）', () => {
    // A 領先 3 km 單騎，B、C、D 是人數最多的主集團
    const riders = [r('A', 4000), r('B', 1000), r('C', 1010), r('D', 1025)];
    const c = selectGlowSubject({ riderId: null, leaderRiderId: null, riders });
    expect(c).toEqual({ riderId: 'D', reason: 'main-group-front' });
  });

  it('領騎人還沒出發或已截斷：退回主集團最前面那位', () => {
    const c = selectGlowSubject({ riderId: null, leaderRiderId: 'B', riders: [r('A', 500), r('B', 0, false), r('C', 480)] });
    expect(c).toEqual({ riderId: 'A', reason: 'fallback-front' });
  });

  it('沒有任何人在路上（沒有領騎人可跟）：回 null，畫面沒有發光軌跡', () => {
    expect(selectGlowSubject({ riderId: null, leaderRiderId: null, riders: [r('A', 0, false)] })).toEqual({ riderId: null, reason: 'none' });
    expect(selectGlowSubject({ riderId: null, leaderRiderId: 'A', riders: [] })).toEqual({ riderId: null, reason: 'none' });
  });

  it('指定領騎人時，領騎人那群就是主集團，即使別群人比較多', () => {
    const riders = [r('L', 5000), r('A', 100), r('B', 110), r('C', 120)];
    expect(mainGroupFront(riders, 'L')).toBe('L');
  });
});

describe('發光對象選擇：個人版', () => {
  it('跟車手自己，不管他是不是最前面', () => {
    const c = selectGlowSubject({ riderId: 'C', leaderRiderId: 'A', riders: [r('A', 900), r('B', 800), r('C', 100)] });
    expect(c).toEqual({ riderId: 'C', reason: 'personal' });
  });

  it('車手自己還沒出發或已截斷時：退回主集團最前面，畫面不會空著；全部不在路上則 none', () => {
    expect(selectGlowSubject({ riderId: 'C', leaderRiderId: null, riders: [r('A', 900), r('C', 0, false)] })).toEqual({
      riderId: 'A',
      reason: 'fallback-front',
    });
    expect(selectGlowSubject({ riderId: 'C', leaderRiderId: null, riders: [r('C', 0, false)] })).toEqual({ riderId: null, reason: 'none' });
  });
});

describe('主集團最前面的 hysteresis', () => {
  it('前後互換、超前不到門檻時沿用上一位，超過才換人', () => {
    const riders = (a: number, b: number) => [r('A', a), r('B', b)];
    expect(mainGroupFront(riders(1000, 1000 + SUBJECT_SWITCH_M - 5), null, 'A')).toBe('A');
    expect(mainGroupFront(riders(1000, 1000 + SUBJECT_SWITCH_M + 1), null, 'A')).toBe('B');
    // 沒有 previous 時直接取最前面
    expect(mainGroupFront(riders(1000, 1020), null, null)).toBe('B');
    // 距離相同時固定取 id 較小者，結果不隨輸入順序變
    expect(mainGroupFront([r('B', 5), r('A', 5)], null)).toBe('A');
  });
});
