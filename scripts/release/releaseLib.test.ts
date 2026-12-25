import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  dmgFileName,
  ghReleaseCommand,
  parseSha256SumsLine,
  releaseNotes,
  repoFromRemote,
  sha256SumsLine,
  shellQuote,
  sumsFileName,
} from './releaseLib.js';

const HEX = 'a'.repeat(64);

describe('檔名', () => {
  it('和 electron-builder 的 artifactName 一致', () => {
    expect(dmgFileName('0.1.0')).toBe('CycleEagleEye-0.1.0-arm64.dmg');
    expect(sumsFileName('0.1.0')).toBe('SHA256SUMS-0.1.0.txt');
  });
});

describe('sha256SumsLine', () => {
  it('兩個空白分隔，可以被解析回來', () => {
    const line = sha256SumsLine(HEX, dmgFileName('1.2.3'));
    expect(line).toBe(`${HEX}  CycleEagleEye-1.2.3-arm64.dmg`);
    expect(parseSha256SumsLine(line)).toEqual({ hex: HEX, fileName: 'CycleEagleEye-1.2.3-arm64.dmg' });
  });

  it('拒絕不是 SHA-256 的值與含換行的檔名', () => {
    expect(() => sha256SumsLine('abc', 'x')).toThrow();
    expect(() => sha256SumsLine(HEX.toUpperCase(), 'x')).toThrow();
    expect(() => sha256SumsLine(HEX, 'a\nb')).toThrow();
  });

  it('真的 shasum -a 256 -c 認得', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-release-'));
    const name = dmgFileName('9.9.9');
    fs.writeFileSync(path.join(dir, name), 'hello');
    const hex = execFileSync('shasum', ['-a', '256', name], { cwd: dir, encoding: 'utf8' }).split(/\s+/)[0]!;
    fs.writeFileSync(path.join(dir, 'SUMS.txt'), `${sha256SumsLine(hex, name)}\n`);
    const out = execFileSync('shasum', ['-a', '256', '-c', 'SUMS.txt'], { cwd: dir, encoding: 'utf8' });
    expect(out.trim()).toBe(`${name}: OK`);
    // 內容被改掉就不通過
    fs.writeFileSync(path.join(dir, name), 'tampered');
    expect(() => execFileSync('shasum', ['-a', '256', '-c', 'SUMS.txt'], { cwd: dir, stdio: 'pipe' })).toThrow();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('shellQuote', () => {
  it('簡單字串不加引號，有單引號與空白時用 bash 安全的寫法', () => {
    expect(shellQuote('SHA256SUMS-0.1.0.txt')).toBe('SHA256SUMS-0.1.0.txt');
    expect(shellQuote("Cycle God's Eye")).toBe(`'Cycle God'\\''s Eye'`);
  });

  it('bash 執行後還原成原字串', () => {
    const s = '/Volumes/AI SSD/安裝包/CycleEagleEye-0.1.0-arm64.dmg';
    const out = execFileSync('bash', ['-c', `printf %s ${shellQuote(s)}`], { encoding: 'utf8' });
    expect(out).toBe(s);
  });
});

describe('repoFromRemote', () => {
  it('認得 https 與 ssh', () => {
    expect(repoFromRemote('https://github.com/lottoGT/CycleEagleEye.git')).toBe('lottoGT/CycleEagleEye');
    expect(repoFromRemote('git@github.com:someone/fork-name.git\n')).toBe('someone/fork-name');
    expect(repoFromRemote('https://github.com/a/b')).toBe('a/b');
    expect(repoFromRemote('https://gitlab.com/a/b.git')).toBeNull();
  });
});

describe('ghReleaseCommand', () => {
  const cmd = ghReleaseCommand({
    version: '0.1.0',
    repo: 'lottoGT/CycleEagleEye',
    releaseDir: '/Volumes/AI-SSD/God-eye-rider/安裝包/release-0.1.0',
    commit: 'b'.repeat(40),
  });

  it('是草稿、帶上 dmg 與校驗碼檔、指定 repo 與 commit', () => {
    const [cd, gh] = cmd.split('\n');
    expect(cd).toBe("cd '/Volumes/AI-SSD/God-eye-rider/安裝包/release-0.1.0'");
    expect(gh).toContain('gh release create v0.1.0 --repo lottoGT/CycleEagleEye --draft');
    expect(gh).toContain('--notes-file release-notes-0.1.0.md');
    expect(gh).toContain(`--target ${'b'.repeat(40)}`);
    expect(gh).toMatch(/CycleEagleEye-0\.1\.0-arm64\.dmg SHA256SUMS-0\.1\.0\.txt update\.json update\.json\.sig$/);
  });

  it('bash 解析出的參數正確（不執行 gh）', () => {
    const gh = cmd.split('\n')[1]!.replace(/^gh /, '');
    const out = execFileSync('bash', ['-c', `printf '%s\\n' ${gh}`], { encoding: 'utf8' }).trim().split('\n');
    expect(out).toContain('CycleEagleEye-0.1.0-arm64.dmg');
    expect(out).toContain("CycleEagleEye 0.1.0");
    expect(out).toContain('--draft');
  });

  it('沒有 commit 時不加 --target', () => {
    expect(ghReleaseCommand({ version: '1.0.0', repo: 'a/b', releaseDir: '/x', commit: null })).not.toContain('--target');
  });
});

describe('releaseNotes', () => {
  const notes = releaseNotes({ version: '0.1.0', sha256: HEX, dmgBytes: 142_514_135, repo: 'lottoGT/CycleEagleEye', commit: 'c0ffee1234' });

  it('有安裝步驟、強制打開、校驗碼與給 AI 的那句話', () => {
    expect(notes).toContain('## 安裝');
    expect(notes).toContain('強制打開');
    expect(notes).toContain('隱私權與安全性');
    expect(notes).toContain(`${HEX}  CycleEagleEye-0.1.0-arm64.dmg`);
    expect(notes).toContain('shasum -a 256 -c SHA256SUMS-0.1.0.txt');
    expect(notes).toContain('請照 https://github.com/lottoGT/CycleEagleEye 的 DEPLOY_WITH_AI.md 幫我安裝');
    expect(notes).toContain('136 MB');
    expect(notes).toContain('`c0ffee1`');
  });

  it('不叫人關閉 Gatekeeper', () => {
    expect(notes).not.toMatch(/xattr -[a-z]*d/);
    expect(notes).toMatch(/請不要.*關閉 Gatekeeper/);
  });
});
