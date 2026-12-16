import { describe, expect, it } from 'vitest';
import { gradeColor, gradeRuns, GRADE_BANDS } from './gradeColors.js';

describe('gradeColor', () => {
  it('依區間上色', () => {
    expect(gradeColor(-8)).toBe(GRADE_BANDS[0]!.color);
    expect(gradeColor(0)).toBe(GRADE_BANDS[1]!.color);
    expect(gradeColor(7)).toBe(GRADE_BANDS[3]!.color);
    expect(gradeColor(20)).toBe(GRADE_BANDS[5]!.color);
  });
});

describe('gradeRuns', () => {
  const pts = (grades: number[], step = 50) => grades.map((g, i) => ({ distM: i * step, gradePct: g }));

  it('相鄰段共用端點，覆蓋整條路線', () => {
    const runs = gradeRuns(pts([0, 0, 0, 8, 8, 8, 8, -5, -5, -5]), 60);
    expect(runs.length).toBeGreaterThanOrEqual(2);
    expect(runs[0]!.points[0]!.distM).toBe(0);
    expect(runs.at(-1)!.points.at(-1)!.distM).toBe(450);
    for (let i = 1; i < runs.length; i++) expect(runs[i]!.points[0]).toBe(runs[i - 1]!.points.at(-1));
  });

  it('過短的雜訊段不會切出新段', () => {
    const runs = gradeRuns(pts([0, 8, 0, 0, 0], 10), 60);
    expect(runs).toHaveLength(1);
  });
});
