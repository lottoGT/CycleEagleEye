import { describe, expect, it } from 'vitest';
import { addRules, moveItem } from './ruleTemplates.js';

describe('rule helpers', () => {
  it('adds picked templates without duplicates', () => {
    expect(addRules(['A', ' B '], ['B', 'C'])).toEqual(['A', ' B ', 'C']);
  });
  it('moves items and ignores out-of-range moves', () => {
    expect(moveItem(['a', 'b', 'c'], 0, 1)).toEqual(['b', 'a', 'c']);
    expect(moveItem(['a', 'b', 'c'], 2, 1)).toEqual(['a', 'c', 'b']);
    const same = ['a', 'b'];
    expect(moveItem(same, 0, -1)).toBe(same);
    expect(moveItem(same, 1, 2)).toBe(same);
  });
});
