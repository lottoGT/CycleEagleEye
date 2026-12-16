import { describe, expect, it } from 'vitest';
import { loadDevice, saveDevice } from './riderDevice.js';
import { memoryStore } from './storage.js';

describe('deviceChoice', () => {
  it('defaults to Traccar and remembers a choice per event', () => {
    const store = memoryStore();
    expect(loadDevice('e1', store)).toBe('traccar');
    saveDevice('e1', 'web', store);
    expect(loadDevice('e1', store)).toBe('web');
    saveDevice('e1', 'garmin', store);
    expect(loadDevice('e1', store)).toBe('garmin');
    expect(loadDevice('e2', store)).toBe('traccar');
  });

  it('ignores unknown stored values and missing storage', () => {
    const store = memoryStore();
    store.setItem('cgel.rider.device.e1', 'bogus');
    expect(loadDevice('e1', store)).toBe('traccar');
    expect(loadDevice('e1', null)).toBe('traccar');
  });
});
