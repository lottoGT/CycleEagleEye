import { describe, expect, it } from 'vitest';
import { ApiRequestError } from './api.js';
import { simulatorBlocker, simulatorErrorText } from './SimulatorPanel.js';

const startsAt = Date.parse('2026-11-21T07:00:00+08:00');
const event = { routeId: 'r1', startsAt, endsAt: startsAt + 5 * 3600_000 };

describe('simulator guards', () => {
  it('explains each window like the server does', () => {
    expect(simulatorBlocker({ ...event, routeId: null }, startsAt)).toMatch(/沒有路線/);
    expect(simulatorBlocker(event, startsAt - 31 * 60_000)).toMatch(/2026-11-21 06:30 起/);
    expect(simulatorBlocker(event, startsAt - 30 * 60_000)).toBeNull();
    expect(simulatorBlocker(event, event.endsAt)).toMatch(/已結束/);
  });

  it('maps server error codes and falls back to the message', () => {
    expect(simulatorErrorText(new ApiRequestError(409, 'route_required', 'x'), event)).toMatch(/沒有路線/);
    expect(simulatorErrorText(new ApiRequestError(500, 'boom', '伺服器錯誤'), event)).toBe('伺服器錯誤');
  });
});
