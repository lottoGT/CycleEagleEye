import { describe, expect, it } from 'vitest';
import { API } from '@cgel/shared';
import { json, loginCookie, PASSCODE, setup } from '../testing.js';
import { passcodeMatches } from './routes.js';

describe('host auth', () => {
  it('compares passcodes and never matches an empty configured passcode', () => {
    expect(passcodeMatches('abc', 'abc')).toBe(true);
    expect(passcodeMatches('abd', 'abc')).toBe(false);
    expect(passcodeMatches('', '')).toBe(false);
  });

  it('refuses every login when ADMIN_PASSCODE is not set', async () => {
    const { app } = setup({ adminPasscode: '' });
    const res = await app.request(API.login, json({ passcode: '' }));
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: { code: 'login_disabled' } });
  });

  it('rejects a wrong passcode and validates the body', async () => {
    const { app } = setup();
    expect((await app.request(API.login, json({ passcode: 'nope' }))).status).toBe(401);
    expect((await app.request(API.login, json({ pass: PASSCODE }))).status).toBe(400);
  });

  it('logs in, reports me, and logs out', async () => {
    const { app } = setup();
    expect(await (await app.request(API.me)).json()).toEqual({ host: false });
    const cookie = await loginCookie(app);
    expect(cookie).toMatch(/^cgel_host=/);
    expect(await (await app.request(API.me, { headers: { cookie } })).json()).toEqual({ host: true });
    await app.request(API.logout, { method: 'POST', headers: { cookie } });
    expect(await (await app.request(API.me, { headers: { cookie } })).json()).toEqual({ host: false });
  });

  it('rate-limits repeated wrong passcodes', async () => {
    const { app } = setup();
    for (let i = 0; i < 10; i++) await app.request(API.login, json({ passcode: 'x' }));
    const res = await app.request(API.login, json({ passcode: PASSCODE }));
    expect(res.status).toBe(429);
  });
});
