import { expect, it } from 'vitest';
import { RequestError } from './client.js';
import { Uplink } from './uplink.js';
const fix = (ts: number) => ({ ts, lat: 24, lng: 121, source: 'phone' as const });

it('斷訊不送，斷線重試時保留原時間，以小批次先補舊點', async () => {
  let fail = true;
  const batches: number[][] = [];
  const link = new Uplink(async reports => {
    if (fail) throw new Error('offline');
    batches.push(reports.map(r => r.ts));
    return { accepted: reports.length };
  }, 2);
  for (const ts of [1, 2, 3]) link.sample(fix(ts), true);
  await link.flush(() => 10);
  expect(link.stats.requests).toBe(0);
  link.sample(fix(4), false);
  await link.flush(() => 10);
  expect(link.pending).toBe(4);
  fail = false;
  for (let i = 0; i < 2; i++) await link.flush(() => 2000);
  expect(batches).toEqual([[1,2],[3,4]]);
  expect(link.stats.replayed).toBe(4);
});

it('HTTP 活動結束丟棄佇列且不再收集定位', async () => {
  const link = new Uplink(async () => { throw new RequestError(409, 'ride_ended'); });
  link.sample(fix(1), false);
  await link.flush();
  link.sample(fix(2), false);
  expect(link.ended).toBe(true);
  expect(link.pending).toBe(0);
  expect(link.stats.rejected).toBe(1);
});
