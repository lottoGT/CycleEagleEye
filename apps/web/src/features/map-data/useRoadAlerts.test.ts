import { afterEach, expect, it, vi } from 'vitest';
import { ROAD_ALERTS_ATTRIBUTION } from '@cgel/shared';
import { queryRoadAlerts } from './useRoadAlerts.js';
import type { RoadAlertsPanelProps } from './RoadAlertsPanel.js';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('starts immediately, allows retry at 10 s and publishes the response without a poll', async () => {
  vi.useFakeTimers();
  const scope = { kind: 'event', eventId: 'test', cred: { kind: 'host' } } as const;
  let slot: RoadAlertsPanelProps['slot'] = { data: null, loading: true, error: null };
  const update = (reduce: (prev: typeof slot) => typeof slot) => { slot = reduce(slot); };
  let resolveFirst!: (response: Response) => void;
  const first = new Promise<Response>(resolve => { resolveFirst = resolve; });
  const response = (road: string) => Response.json({
    alerts: [], routeRoads: [road], routeCounties: [], liveAvailable: true, liveWarning: null,
    coverageNotices: [], sources: [], attribution: ROAD_ALERTS_ATTRIBUTION,
  });
  const fetcher = vi.fn<typeof fetch>().mockReturnValueOnce(first).mockResolvedValueOnce(response('new'));
  vi.stubGlobal('fetch', fetcher);
  const stop = queryRoadAlerts(scope, update);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(fetcher.mock.calls[0]?.[1]?.priority).toBe('high');
  await vi.advanceTimersByTimeAsync(9999);
  expect(slot.slow).toBeFalsy();
  await vi.advanceTimersByTimeAsync(1);
  expect(slot.slow).toBe(true);
  stop();
  expect(fetcher.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  const cleanup = queryRoadAlerts(scope, update);
  await vi.advanceTimersByTimeAsync(0);
  expect(slot.data?.routeRoads).toEqual(['new']);
  expect(slot.loading).toBe(false);
  resolveFirst(response('old'));
  await vi.advanceTimersByTimeAsync(10001);
  expect(slot.data?.routeRoads).toEqual(['new']);
  expect(slot.slow).toBeFalsy();
  cleanup();
});
