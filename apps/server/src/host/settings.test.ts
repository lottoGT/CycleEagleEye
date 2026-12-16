import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { API, type HostSettingsResponse } from '@cgel/shared';
import { hostWithEvent, joinRider, json, loginCookie, setup } from '../testing.js';

const tmpDirs: string[] = [];
function makeTmp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const d of tmpDirs) {
    // 若測試把某資料夾改為唯讀，清理前先恢復寫入權限
    try {
      fs.chmodSync(d, 0o755);
    } catch {
      // ignore
    }
    fs.rmSync(d, { recursive: true, force: true });
  }
});

describe('host settings API', () => {
  it('requires host authentication (401 for anonymous, rider, spectator)', async () => {
    const dataDir = makeTmp('cgel-hs-auth-');
    const volumesDir = makeTmp('cgel-hs-vol-');
    const ctx = setup({ recap: { dataDir }, hostSettings: { volumesDir } });
    const host = await hostWithEvent(ctx);
    const rider = await joinRider(ctx.app, host.event.id, host.links.riderInviteToken);

    expect((await ctx.app.request(API.hostSettings)).status).toBe(401);
    expect((await ctx.app.request(API.hostSettings, json({ recapVideoDir: null }, {}, 'PATCH'))).status).toBe(401);

    const riderHeaders = { authorization: `Bearer ${rider.data.riderToken}` };
    expect((await ctx.app.request(API.hostSettings, { headers: riderHeaders })).status).toBe(401);
    expect((await ctx.app.request(API.hostSettings, json({ recapVideoDir: null }, riderHeaders, 'PATCH'))).status).toBe(401);

    expect((await ctx.app.request(`${API.hostSettings}?t=${host.links.spectatorToken}`)).status).toBe(401);
  });

  it('lists default location and external volumes in suggestions (excluding Macintosh HD symlink and Recovery)', async () => {
    const dataDir = makeTmp('cgel-hs-data-');
    const volumesDir = makeTmp('cgel-hs-vols-');
    fs.mkdirSync(path.join(volumesDir, 'MySSD'));
    fs.mkdirSync(path.join(volumesDir, 'Recovery'));
    fs.symlinkSync('/', path.join(volumesDir, 'Macintosh HD'));

    const ctx = setup({ recap: { dataDir }, hostSettings: { volumesDir } });
    const cookie = await loginCookie(ctx.app);

    const res = await ctx.app.request(API.hostSettings, { headers: { cookie } });
    expect(res.status).toBe(200);
    const body = (await res.json()) as HostSettingsResponse;
    expect(body.settings.recapVideoDir).toBeNull();
    expect(body.current.path).toBe(path.join(dataDir, 'recap', 'videos'));
    expect(body.current.writable).toBe(true);
    expect(typeof body.current.freeBytes).toBe('number');

    expect(body.suggestions.map((s) => s.label)).toEqual(['預設（專案 data 資料夾）', '外接硬碟 MySSD']);
    const ssd = body.suggestions[1]!;
    expect(ssd.path).toBe(path.join(volumesDir, 'MySSD', 'God-eye-rider', '紀念影片'));
    expect(ssd.exists).toBe(false);
    expect(ssd.writable).toBe(true);
    expect(typeof ssd.freeBytes).toBe('number');
    // GET 建議清單絕不可主動建立資料夾
    expect(fs.existsSync(ssd.path)).toBe(false);
  });

  it('validates storage path rules on PATCH (relative, .., system dirs, repo source dir, non-writable, auto-create)', async () => {
    const dataDir = makeTmp('cgel-hs-val-data-');
    const volumesDir = makeTmp('cgel-hs-val-vols-');
    const repoRoot = makeTmp('cgel-hs-repo-');
    fs.mkdirSync(path.join(repoRoot, 'apps/server'), { recursive: true });

    const ctx = setup({ recap: { dataDir }, hostSettings: { volumesDir, repoRoot } });
    const cookie = await loginCookie(ctx.app);

    const patch = async (recapVideoDir: string | null) =>
      ctx.app.request(API.hostSettings, json({ recapVideoDir }, { cookie }, 'PATCH'));

    // 相對路徑
    const relRes = await patch('relative/videos');
    expect(relRes.status).toBe(400);
    expect(((await relRes.json()) as { error: { code: string } }).error.code).toBe('invalid_storage_dir');

    // 空字串
    expect((await patch('   ')).status).toBe(400);

    // 含 ..
    expect((await patch('/tmp/../tmp/videos')).status).toBe(400);

    // 系統目錄
    for (const sysPath of ['/', '/System', '/System/Library', '/Library/Caches/test', '/usr/local', '/bin', '/etc', '/private', '/private/etc', '/Volumes']) {
      const r = await patch(sysPath);
      expect(r.status, `should reject ${sysPath}`).toBe(400);
      expect(((await r.json()) as { error: { code: string } }).error.code).toBe('invalid_storage_dir');
    }

    // 專案原始碼目錄
    expect((await patch(repoRoot)).status).toBe(400);
    expect((await patch(path.join(repoRoot, 'apps/server'))).status).toBe(400);

    // 未連接的外接硬碟
    expect((await patch(path.join(volumesDir, 'UnpluggedSSD', 'videos'))).status).toBe(400);

    // 存在但不是資料夾（檔案）
    const existingFile = path.join(makeTmp('cgel-hs-file-'), 'not-a-dir');
    fs.writeFileSync(existingFile, 'hello');
    expect((await patch(existingFile)).status).toBe(400);

    // 不可寫入的資料夾
    const roDir = makeTmp('cgel-hs-ro-');
    fs.chmodSync(roDir, 0o555);
    const roRes = await patch(path.join(roDir, 'nested'));
    expect(roRes.status).toBe(400);
    expect(((await roRes.json()) as { error: { code: string } }).error.code).toBe('invalid_storage_dir');

    // 不存在的可寫入路徑會自動建立並儲存成功，且不會殘留測試檔
    const targetParent = makeTmp('cgel-hs-ok-');
    const customDir = path.join(targetParent, 'sub', 'videos');
    const okRes = await patch(customDir);
    expect(okRes.status).toBe(200);
    const okBody = (await okRes.json()) as HostSettingsResponse;
    expect(okBody.settings.recapVideoDir).toBe(customDir);
    expect(okBody.current.path).toBe(customDir);
    expect(okBody.current.exists).toBe(true);
    expect(okBody.current.writable).toBe(true);
    expect(fs.existsSync(customDir)).toBe(true);
    expect(fs.readdirSync(customDir)).toEqual([]);

    // 改回 null 恢復預設
    const resetRes = await patch(null);
    expect(resetRes.status).toBe(200);
    const resetBody = (await resetRes.json()) as HostSettingsResponse;
    expect(resetBody.settings.recapVideoDir).toBeNull();
    expect(resetBody.current.path).toBe(path.join(dataDir, 'recap', 'videos'));
  });
});
