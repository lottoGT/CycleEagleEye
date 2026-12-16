import { describe, expect, it } from 'vitest';
import { formatRiderCapSummary, splitRiderCounts } from './RidersPanel.js';

describe('RidersPanel counts', () => {
  it('excludes simulated riders from the real rider count and formats optional simulated suffix', () => {
    expect(splitRiderCounts([])).toEqual({ realCount: 0, simulatedCount: 0 });
    expect(formatRiderCapSummary([{ simulated: false }, { simulated: false }], 10)).toBe('已加入 2 / 上限 10');

    const mixed = [
      { simulated: false },
      { simulated: true },
      { simulated: true },
      { simulated: false },
      { simulated: true },
    ];
    expect(splitRiderCounts(mixed)).toEqual({ realCount: 2, simulatedCount: 3 });
    expect(formatRiderCapSummary(mixed, 3)).toBe('已加入 2 / 上限 3（另有模擬 3 位）');
  });
});
