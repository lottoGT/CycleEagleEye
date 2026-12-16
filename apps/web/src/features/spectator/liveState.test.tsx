import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { riderRows } from '../rider/view.js';
import { buildBoard } from './board.js';
import { toViewerRiders } from './camera.js';
import { rider, snapshot, state } from './fixtures.js';
import { ageSnapshot, signalText } from './liveState.js';
import { RiderLabel } from './RiderLabel.js';

it.each([true, false])('ages a quiet room on the server clock with online=%s', online => {
  const a = rider('a');
  const live = state('a', { online, speedKph: 14.4, powerW: 199, hrBpm: 155, cadenceRpm: 80, lastSeenAt: 1000 });
  const raw = snapshot({ serverTime: 11000, riders: [a], states: [live] });
  expect(ageSnapshot(raw, 600000, 635000)).toBe(raw);
  expect(signalText(1000, 46000)).toBeNull();
  const stale = ageSnapshot(raw, 600000, 830000)!;
  expect(stale.states[0]).toMatchObject({ speedKph: null, hrBpm: null, powerW: null, cadenceRpm: null, online });
  expect(riderRows(stale, 'a')[0]?.signal).toBe('訊號中斷 240s');
  expect(buildBoard(stale).sections[0]?.rows[0]).toMatchObject({ signal: '訊號中斷 240s', speedKph: null });
  const label = toViewerRiders(stale, null, new Set())[0]!.spectatorLabel!;
  const html = renderToStaticMarkup(<RiderLabel id="a" color={a.color} label={label} nodes={new Map()} onPick={() => {}} />);
  expect(html).toContain('訊號中斷 240s');
  expect(html).toContain('— km/h · — W');
  expect(html).not.toMatch(/14\.4|199 W|155 bpm/);
  expect(live.speedKph).toBe(14.4);
  expect(buildBoard(stale, { ended: true }).sections[0]?.rows[0]?.signal).toBeNull();
  expect(riderRows({ ...stale, riders: [{ ...a, finishedAt: 10000 }] }, 'a')[0]?.signal).toBeNull();
});

it('expires only stale support fixes on the server clock even without any riders', () => {
  const car = {
    id: 'a', name: '補給車', color: '#38bdf8', sharing: true, lat: 25, lng: 121,
    ts: 1000, headingDeg: null, speedMps: null,
  };
  const newer = { ...car, id: 'b', ts: 11000 };
  const raw = snapshot({ serverTime: 11000, supportVehicles: [car, newer] });
  expect(ageSnapshot(raw, 600000, 635000)).toBe(raw);
  const aged = ageSnapshot(raw, 600000, 635001)!;
  expect(aged.supportVehicles).toEqual([newer]);
  expect(raw.supportVehicles).toHaveLength(2);
  expect(toViewerRiders(aged, null, new Set())).toEqual([]);
  expect(buildBoard(aged).sections.flatMap(s => s.rows)).toEqual([]);
});
