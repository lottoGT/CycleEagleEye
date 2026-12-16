import { describe, expect, it, vi } from 'vitest';
import {
  API,
  EXTERNAL_LINK_TTL_AFTER_END_MS,
  type HostRider,
  type JoinEventResponse,
  type Rider,
} from '@cgel/shared';
import { openDb } from '../db.js';
import { hostWithEvent, joinRider, json, setup } from '../testing.js';
import { hashRecoveryPassword, verifyRecoveryPassword } from './password.js';

describe('rider recovery password & unique names', () => {
  it('stores scrypt hash with unique per-rider salt (never plaintext) and exposes hasRecoveryPassword to host only', async () => {
    const db = openDb(':memory:');
    const ctx = setup({ db });
    const { event, links, cookie } = await hostWithEvent(ctx);
    const secret = 'my-secret-pass-9876';

    const a = await joinRider(ctx.app, event.id, links.riderInviteToken, {
      name: '小騾',
      recoveryPassword: secret,
    });
    const b = await joinRider(ctx.app, event.id, links.riderInviteToken, {
      name: '大騾',
      recoveryPassword: secret,
    });
    // 沒帶密碼的舊客戶端仍能加入
    const legacy = await joinRider(ctx.app, event.id, links.riderInviteToken, {
      name: '舊版車手',
    });

    expect(a.res.status).toBe(201);
    expect(b.res.status).toBe(201);
    expect(legacy.res.status).toBe(201);

    // 回應不可含明文密碼或雜湊欄位
    const rawJoinBody = JSON.stringify(a.data);
    expect(rawJoinBody).not.toContain(secret);
    expect(rawJoinBody).not.toContain('scrypt$');
    expect(rawJoinBody).not.toContain('recoveryPassword');

    // 資料庫裡存的是 scrypt 雜湊，絕非明文，且相同密碼兩位車手 salt 不同
    const rowA = db.prepare('SELECT recovery_password_hash FROM riders WHERE id = ?').get(a.data.rider.id) as {
      recovery_password_hash: string | null;
    };
    const rowB = db.prepare('SELECT recovery_password_hash FROM riders WHERE id = ?').get(b.data.rider.id) as {
      recovery_password_hash: string | null;
    };
    const rowLegacy = db.prepare('SELECT recovery_password_hash FROM riders WHERE id = ?').get(legacy.data.rider.id) as {
      recovery_password_hash: string | null;
    };
    expect(rowA.recovery_password_hash).toMatch(/^scrypt\$\d+\$\d+\$\d+\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
    expect(rowA.recovery_password_hash).not.toContain(secret);
    expect(rowB.recovery_password_hash).not.toBe(rowA.recovery_password_hash);
    expect(rowLegacy.recovery_password_hash).toBeNull();
    expect(await verifyRecoveryPassword(secret, rowA.recovery_password_hash)).toBe(true);
    expect(await verifyRecoveryPassword('wrong-pass', rowA.recovery_password_hash)).toBe(false);

    // 主辦人列表帶 hasRecoveryPassword，不帶密碼本身
    const hostRes = await ctx.app.request(API.joinEvent(event.id), { headers: { cookie } });
    expect(hostRes.status).toBe(200);
    const hostRaw = await hostRes.text();
    expect(hostRaw).not.toContain(secret);
    expect(hostRaw).not.toContain('scrypt$');
    const hostList = JSON.parse(hostRaw) as HostRider[];
    expect(hostList.map((r) => [r.name, r.hasRecoveryPassword])).toEqual([
      ['小騾', true],
      ['大騾', true],
      ['舊版車手', false],
    ]);
  });

  it('rejects duplicate rider names on join (trimmed, case-insensitive) with 409 name_taken', async () => {
    const ctx = setup();
    const { event, links } = await hostWithEvent(ctx);
    const other = await hostWithEvent(ctx);

    const first = await joinRider(ctx.app, event.id, links.riderInviteToken, {
      name: '  Luo  ',
      recoveryPassword: 'pass1234',
    });
    expect(first.res.status).toBe(201);
    expect(first.data.rider.name).toBe('Luo');

    // 同名、大小寫不同、前後空白都撞名
    for (const dup of ['Luo', 'luo', 'LUO', '  lUo  ']) {
      const res = await ctx.app.request(
        API.joinEvent(event.id),
        json({ inviteToken: links.riderInviteToken, name: dup, acceptedRules: true, recoveryPassword: 'abcd' }),
      );
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ error: { code: 'name_taken' } });
    }

    // 空白名字被拒
    const blank = await ctx.app.request(
      API.joinEvent(event.id),
      json({ inviteToken: links.riderInviteToken, name: '   ', acceptedRules: true, recoveryPassword: 'abcd' }),
    );
    expect(blank.status).toBe(400);

    // 不同活動可以用同名
    const otherEvent = await joinRider(ctx.app, other.event.id, other.links.riderInviteToken, {
      name: 'luo',
      recoveryPassword: 'abcd',
    });
    expect(otherEvent.res.status).toBe(201);

    // 原車手退出後，同名字可以再次加入
    const del = await ctx.app.request(API.riderMe(event.id), {
      method: 'DELETE',
      headers: { authorization: `Bearer ${first.data.riderToken}` },
    });
    expect(del.status).toBe(204);
    const rejoin = await joinRider(ctx.app, event.id, links.riderInviteToken, {
      name: 'Luo',
      recoveryPassword: 'newpass',
    });
    expect(rejoin.res.status).toBe(201);
  });

  it('rejects duplicate names on PATCH rename with 409 name_taken, allows self case-change, and lets rider set/change recoveryPassword', async () => {
    const ctx = setup();
    const { event, links, cookie } = await hostWithEvent(ctx);
    const a = (await joinRider(ctx.app, event.id, links.riderInviteToken, { name: 'Alice' })).data;
    const b = (await joinRider(ctx.app, event.id, links.riderInviteToken, { name: 'Bob', recoveryPassword: 'old-pass' })).data;
    const authA = { authorization: `Bearer ${a.riderToken}` };
    const authB = { authorization: `Bearer ${b.riderToken}` };

    // B 改名為 Alice（含大小寫與空白變化）→ 409
    for (const dup of ['Alice', 'alice', '  ALICE  ']) {
      const res = await ctx.app.request(API.riderMe(event.id), json({ name: dup }, authB, 'PATCH'));
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ error: { code: 'name_taken' } });
    }

    // 自己改大小寫允許
    const selfCase = await ctx.app.request(API.riderMe(event.id), json({ name: '  ALICE  ' }, authA, 'PATCH'));
    expect(selfCase.status).toBe(200);
    expect(((await selfCase.json()) as Rider).name).toBe('ALICE');

    // A 原本沒設密碼，透過 PATCH 補設
    const setPw = await ctx.app.request(
      API.riderMe(event.id),
      json({ recoveryPassword: 'alice-pass-1' }, authA, 'PATCH'),
    );
    expect(setPw.status).toBe(200);
    const setPwText = await setPw.text();
    expect(setPwText).not.toContain('alice-pass-1');

    // 主辦人列表 now shows hasRecoveryPassword: true
    const hostList = (await (await ctx.app.request(API.joinEvent(event.id), { headers: { cookie } })).json()) as HostRider[];
    expect(hostList.find((r) => r.id === a.rider.id)?.hasRecoveryPassword).toBe(true);

    // A 用補設的密碼可取回
    const recA = await ctx.app.request(
      API.riderRecover(event.id),
      json({ inviteToken: links.riderInviteToken, name: 'alice', recoveryPassword: 'alice-pass-1' }),
    );
    expect(recA.status).toBe(200);

    // B 更換密碼：舊密碼失效、新密碼有效
    const changePw = await ctx.app.request(
      API.riderMe(event.id),
      json({ recoveryPassword: 'new-pass-2' }, authB, 'PATCH'),
    );
    expect(changePw.status).toBe(200);
    const oldTry = await ctx.app.request(
      API.riderRecover(event.id),
      json({ inviteToken: links.riderInviteToken, name: 'Bob', recoveryPassword: 'old-pass' }),
    );
    expect(oldTry.status).toBe(401);
    const newTry = await ctx.app.request(
      API.riderRecover(event.id),
      json({ inviteToken: links.riderInviteToken, name: 'Bob', recoveryPassword: 'new-pass-2' }),
    );
    expect(newTry.status).toBe(200);
  });

  it('recovers rider with a new token while keeping old token valid and pairingCode unchanged (including after ride ends)', async () => {
    const ctx = setup();
    const { event, links } = await hostWithEvent(ctx);
    const joined = (
      await joinRider(ctx.app, event.id, links.riderInviteToken, {
        name: '小騾Rider',
        recoveryPassword: 'bike-2026',
      })
    ).data;

    const res = await ctx.app.request(
      API.riderRecover(event.id),
      json({
        inviteToken: links.riderInviteToken,
        name: '  小騾RIDER  ',
        recoveryPassword: 'bike-2026',
      }),
    );
    expect(res.status).toBe(200);
    const recovered = (await res.json()) as JoinEventResponse;
    expect(recovered.rider).toEqual(joined.rider);
    expect(recovered.pairingCode).toBe(joined.pairingCode);
    expect(recovered.riderToken).not.toBe(joined.riderToken);
    expect(recovered.riderToken.length).toBeGreaterThanOrEqual(40);

    // 新舊 token 都可用
    for (const token of [joined.riderToken, recovered.riderToken]) {
      const snap = await ctx.app.request(API.snapshot(event.id), {
        headers: { authorization: `Bearer ${token}` },
      });
      expect(snap.status).toBe(200);
    }

    // 活動已結束仍可取回（看回顧、上傳照片）
    ctx.clock.set(event.endsAt + 60_000);
    const afterEnd = await ctx.app.request(
      API.riderRecover(event.id),
      json({
        inviteToken: links.riderInviteToken,
        name: '小騾Rider',
        recoveryPassword: 'bike-2026',
      }),
    );
    expect(afterEnd.status).toBe(200);
    const afterEndData = (await afterEnd.json()) as JoinEventResponse;
    expect(afterEndData.rider.id).toBe(joined.rider.id);
    expect(afterEndData.pairingCode).toBe(joined.pairingCode);
  });

  it('returns identical 401 invalid_credentials for nonexistent name, no password set, and wrong password', async () => {
    const ctx = setup();
    const { event, links } = await hostWithEvent(ctx);
    await joinRider(ctx.app, event.id, links.riderInviteToken, { name: 'NoPass' });
    await joinRider(ctx.app, event.id, links.riderInviteToken, { name: 'HasPass', recoveryPassword: 'correct-pw' });

    const r1 = await ctx.app.request(
      API.riderRecover(event.id),
      json({ inviteToken: links.riderInviteToken, name: 'Ghost', recoveryPassword: 'any-password' }),
    );
    const r2 = await ctx.app.request(
      API.riderRecover(event.id),
      json({ inviteToken: links.riderInviteToken, name: 'NoPass', recoveryPassword: 'any-password' }),
    );
    const r3 = await ctx.app.request(
      API.riderRecover(event.id),
      json({ inviteToken: links.riderInviteToken, name: 'HasPass', recoveryPassword: 'wrong-password' }),
    );

    expect(r1.status).toBe(401);
    expect(r2.status).toBe(401);
    expect(r3.status).toBe(401);
    const b1 = await r1.json();
    const b2 = await r2.json();
    const b3 = await r3.json();
    expect(b1).toMatchObject({ error: { code: 'invalid_credentials' } });
    expect(b2).toEqual(b1);
    expect(b3).toEqual(b1);
  });

  it('rate-limits 5 failed attempts per event+name within 15 minutes and returns 429 on 6th attempt until window passes', async () => {
    const ctx = setup();
    const { event, links } = await hostWithEvent(ctx);
    const other = await hostWithEvent(ctx);
    await joinRider(ctx.app, event.id, links.riderInviteToken, { name: 'Target', recoveryPassword: 'right-pw' });
    await joinRider(ctx.app, event.id, links.riderInviteToken, { name: 'OtherRider', recoveryPassword: 'other-pw' });
    await joinRider(ctx.app, other.event.id, other.links.riderInviteToken, { name: 'Target', recoveryPassword: 'right-pw' });

    const variants = ['Target', 'target', ' TARGET ', 'tArGeT', 'target  '];
    for (const name of variants) {
      const res = await ctx.app.request(
        API.riderRecover(event.id),
        json({ inviteToken: links.riderInviteToken, name, recoveryPassword: 'wrong' }),
      );
      expect(res.status).toBe(401);
    }

    // 第 6 次就算帶正確密碼也回 429
    const sixth = await ctx.app.request(
      API.riderRecover(event.id),
      json({ inviteToken: links.riderInviteToken, name: 'target', recoveryPassword: 'right-pw' }),
    );
    expect(sixth.status).toBe(429);
    expect(await sixth.json()).toMatchObject({ error: { code: 'too_many_attempts' } });

    // 同活動其他名字不受影響
    const otherRider = await ctx.app.request(
      API.riderRecover(event.id),
      json({ inviteToken: links.riderInviteToken, name: 'OtherRider', recoveryPassword: 'other-pw' }),
    );
    expect(otherRider.status).toBe(200);

    // 其他活動同名字不受影響
    const otherEvent = await ctx.app.request(
      API.riderRecover(other.event.id),
      json({ inviteToken: other.links.riderInviteToken, name: 'Target', recoveryPassword: 'right-pw' }),
    );
    expect(otherEvent.status).toBe(200);

    // 過了 15 分鐘視窗後恢復可用
    ctx.clock.advance(15 * 60_000 + 1);
    const afterWindow = await ctx.app.request(
      API.riderRecover(event.id),
      json({ inviteToken: links.riderInviteToken, name: 'Target', recoveryPassword: 'right-pw' }),
    );
    expect(afterWindow.status).toBe(200);
  });

  it('enforces inviteToken, link expiry, trash status, and route ordering for riders/recover', async () => {
    const ctx = setup();
    const { event, links, cookie } = await hostWithEvent(ctx);
    await joinRider(ctx.app, event.id, links.riderInviteToken, { name: 'RiderOne', recoveryPassword: 'pw1234' });

    // 錯誤邀請連結 → 403
    const badInvite = await ctx.app.request(
      API.riderRecover(event.id),
      json({ inviteToken: 'wrong-token', name: 'RiderOne', recoveryPassword: 'pw1234' }),
    );
    expect(badInvite.status).toBe(403);
    expect(await badInvite.json()).toMatchObject({ error: { code: 'invalid_invite' } });

    // 路由順序：POST riders/recover 進入 recover（不會被當成 :riderId）
    const okRecover = await ctx.app.request(
      `/api/events/${event.id}/riders/recover`,
      json({ inviteToken: links.riderInviteToken, name: 'RiderOne', recoveryPassword: 'pw1234' }),
    );
    expect(okRecover.status).toBe(200);

    // 活動移到垃圾桶 → 410 link_expired（no-store）
    const trash = await ctx.app.request(API.eventTrash(event.id), { method: 'POST', headers: { cookie } });
    expect(trash.status).toBe(200);
    const inTrash = await ctx.app.request(
      API.riderRecover(event.id),
      json({ inviteToken: links.riderInviteToken, name: 'RiderOne', recoveryPassword: 'pw1234' }),
    );
    expect(inTrash.status).toBe(410);
    expect(inTrash.headers.get('cache-control')).toBe('no-store');
    expect(await inTrash.json()).toMatchObject({ error: { code: 'link_expired' } });

    // 還原後恢復
    const restore = await ctx.app.request(API.eventTrash(event.id), { method: 'DELETE', headers: { cookie } });
    expect(restore.status).toBe(200);
    const restored = await ctx.app.request(
      API.riderRecover(event.id),
      json({ inviteToken: links.riderInviteToken, name: 'RiderOne', recoveryPassword: 'pw1234' }),
    );
    expect(restored.status).toBe(200);

    // 對外連結過期 → 410 link_expired（no-store）
    ctx.clock.set(event.endsAt + EXTERNAL_LINK_TTL_AFTER_END_MS);
    const expired = await ctx.app.request(
      API.riderRecover(event.id),
      json({ inviteToken: links.riderInviteToken, name: 'RiderOne', recoveryPassword: 'pw1234' }),
    );
    expect(expired.status).toBe(410);
    expect(expired.headers.get('cache-control')).toBe('no-store');
    expect(await expired.json()).toMatchObject({ error: { code: 'link_expired' } });
  });

  it('never leaks plaintext password to console logs or error responses', async () => {
    const ctx = setup();
    const { event, links } = await hostWithEvent(ctx);
    const secret = 'TOP-SECRET-778899';
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});

    try {
      const joinRes = await ctx.app.request(
        API.joinEvent(event.id),
        json({ inviteToken: links.riderInviteToken, name: 'SafeRider', acceptedRules: true, recoveryPassword: secret }),
      );
      const joinText = await joinRes.text();
      expect(joinText).not.toContain(secret);
      const { riderToken } = JSON.parse(joinText) as JoinEventResponse;

      // 失敗的 recover（密碼太長 / 密碼錯誤 / 成功）
      const tooLongSecret = `${secret}-${'x'.repeat(60)}`;
      const badLen = await ctx.app.request(
        API.riderRecover(event.id),
        json({ inviteToken: links.riderInviteToken, name: 'SafeRider', recoveryPassword: tooLongSecret }),
      );
      expect(await badLen.text()).not.toContain(secret);

      const wrongTry = await ctx.app.request(
        API.riderRecover(event.id),
        json({ inviteToken: links.riderInviteToken, name: 'SafeRider', recoveryPassword: `${secret}-bad` }),
      );
      expect(await wrongTry.text()).not.toContain(secret);

      const okTry = await ctx.app.request(
        API.riderRecover(event.id),
        json({ inviteToken: links.riderInviteToken, name: 'SafeRider', recoveryPassword: secret }),
      );
      expect(await okTry.text()).not.toContain(secret);

      // PATCH 改密碼
      const nextSecret = 'NEXT-SECRET-112233';
      const patchRes = await ctx.app.request(
        API.riderMe(event.id),
        json({ recoveryPassword: nextSecret }, { authorization: `Bearer ${riderToken}` }, 'PATCH'),
      );
      expect(await patchRes.text()).not.toContain(nextSecret);

      const allLogs = [
        ...logSpy.mock.calls,
        ...warnSpy.mock.calls,
        ...errSpy.mock.calls,
        ...infoSpy.mock.calls,
      ]
        .flat()
        .map(String)
        .join('\n');
      expect(allLogs).not.toContain(secret);
      expect(allLogs).not.toContain(nextSecret);
    } finally {
      logSpy.mockRestore();
      warnSpy.mockRestore();
      errSpy.mockRestore();
      infoSpy.mockRestore();
    }
  });

  it('rejects malformed stored hashes safely in verifyRecoveryPassword', async () => {
    const valid = await hashRecoveryPassword('pass1234');
    expect(await verifyRecoveryPassword('pass1234', valid)).toBe(true);
    expect(await verifyRecoveryPassword('pass1234', 'not-a-hash')).toBe(false);
    expect(await verifyRecoveryPassword('pass1234', 'scrypt$0$8$1$aa$bb')).toBe(false);
    expect(await verifyRecoveryPassword('pass1234', null)).toBe(false);
  });
});
