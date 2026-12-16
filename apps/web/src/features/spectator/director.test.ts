import { describe, expect, it } from 'vitest';
import type { RiderGroup } from '@cgel/shared';
import { initialDirector, LEAD_DWELL_MS, OTHER_DWELL_MS, stepDirector, type DirectorState } from './director.js';
import { group } from './fixtures.js';

const three = [group('g1', ['a', 'b'], { label: '領先集團' }), group('g2', ['c', 'd'], { label: '主集團' }), group('g3', ['e'], { label: '落後集團' })];

/** 以 1 秒為步長跑一段時間，回傳每秒看的集團標籤 */
function run(groupsAt: (t: number) => RiderGroup[], seconds: number) {
  let s: DirectorState = initialDirector(0);
  const labels: string[] = [];
  for (let t = 0; t <= seconds * 1000; t += 1000) {
    const r = stepDirector(s, groupsAt(t), t);
    s = r.state;
    labels.push(r.shot?.label ?? '-');
  }
  return labels;
}

describe('stepDirector', () => {
  it('uses the production default rhythm of 25 s lead / 10 s others', () => {
    expect(LEAD_DWELL_MS).toBe(25_000);
    expect(OTHER_DWELL_MS).toBe(10_000);
  });

  it('no groups: no shot', () => {
    expect(stepDirector(initialDirector(0), [], 99_000).shot).toBeNull();
  });

  it('one group: follows it forever', () => {
    const labels = run(() => [group('g1', ['a', 'b'], { label: '主集團' })], 120);
    expect(new Set(labels)).toEqual(new Set(['主集團']));
  });

  it('cycles lead 25 s → other 10 s → lead, rotating through the other groups', () => {
    const labels = run(() => three, 90);
    expect(labels.slice(0, 25).every((l) => l === '領先集團')).toBe(true);
    expect(labels.slice(25, 35).every((l) => l === '主集團')).toBe(true);
    expect(labels.slice(35, 60).every((l) => l === '領先集團')).toBe(true);
    expect(labels.slice(60, 70).every((l) => l === '落後集團')).toBe(true);
    expect(labels[70]).toBe('領先集團');
  });

  it('keeps watching the same riders when group ids are reshuffled', () => {
    let s: DirectorState = { phase: 'other', phaseStartedAt: 0, nextOther: 1, watching: ['c', 'd'] };
    // c、d 所在的集團在新快照變成第 3 組（前面多分出一組）
    const reshuffled = [group('g1', ['a'], { label: '領先集團' }), group('g2', ['b'], { label: '追趕集團' }), group('g3', ['c', 'd', 'x'], { label: '主集團' })];
    const r = stepDirector(s, reshuffled, 3000);
    expect(r.shot).toMatchObject({ label: '主集團', groupIndex: 2 });
    expect(r.state.watching).toEqual(['c', 'd', 'x']);
    s = r.state;
    expect(stepDirector(s, reshuffled, 9000).shot?.label).toBe('主集團');
  });

  it('returns to the lead group early when the watched group merges into it', () => {
    const s: DirectorState = { phase: 'other', phaseStartedAt: 0, nextOther: 1, watching: ['c', 'd'] };
    const merged = [group('g1', ['a', 'b', 'c', 'd'], { label: '主集團' }), group('g2', ['e'], { label: '落後集團' })];
    const r = stepDirector(s, merged, 2000);
    expect(r.shot?.groupIndex).toBe(0);
    expect(r.state.phase).toBe('lead');
    expect(r.state.phaseStartedAt).toBe(2000);
  });

  it('wraps the rotation index when the number of groups shrinks', () => {
    const s: DirectorState = { phase: 'lead', phaseStartedAt: 0, nextOther: 5, watching: [] };
    const r = stepDirector(s, three, LEAD_DWELL_MS);
    expect(r.shot?.groupIndex).toBe(1 + (5 % 2));
  });

  it('accepts custom timing', () => {
    const r = stepDirector(initialDirector(0), three, 5000, { leadDwellMs: 5000, otherDwellMs: 2000 });
    expect(r.shot?.groupIndex).toBe(1);
  });
});
