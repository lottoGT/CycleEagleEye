import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { VideoPackManifest } from '@cgel/shared';
import {
  buildManifest,
  collectDependencyClosure,
  DEFAULT_SSD_OUT_DIR,
  listStageFiles,
  parseArgs,
  resolveOutDir,
} from './packLib.js';

const tmpDirs: string[] = [];
function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-packlib-'));
  tmpDirs.push(d);
  return d;
}
afterAll(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
});

function writePkg(root: string, name: string, pkg: object, extraFiles: Record<string, string> = {}): void {
  const dir = path.join(root, 'node_modules', name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, ...pkg }));
  for (const [f, c] of Object.entries(extraFiles)) fs.writeFileSync(path.join(dir, f), c);
}

describe('resolveOutDir', () => {
  it('uses --out when given', () => {
    expect(resolveOutDir({ out: 'x/y', tmpDir: '/tmp', exists: () => true })).toBe(path.resolve('x/y'));
  });
  it('uses the SSD folder when the SSD is mounted, otherwise falls back to the temp dir', () => {
    expect(resolveOutDir({ tmpDir: '/tmp/t', exists: () => true })).toBe(DEFAULT_SSD_OUT_DIR);
    expect(resolveOutDir({ tmpDir: '/tmp/t', exists: () => false })).toBe(path.join('/tmp/t', 'cgel-video-pack-out'));
  });
});

describe('parseArgs', () => {
  it('parses --out and --keep-stage', () => {
    expect(parseArgs(['--out', '/a', '--keep-stage'])).toEqual({ out: '/a', keepStage: true });
    expect(parseArgs(['--out=/b'])).toEqual({ out: '/b', keepStage: false });
    expect(parseArgs([])).toEqual({ out: null, keepStage: false });
  });
  it('rejects unknown flags and a dangling --out', () => {
    expect(() => parseArgs(['--nope'])).toThrow();
    expect(() => parseArgs(['--out'])).toThrow();
  });
});

describe('collectDependencyClosure', () => {
  it('follows dependencies and the wanted optional dependency only, not peers or dev', () => {
    const root = tmp();
    writePkg(root, '@r/renderer', {
      dependencies: { core: '1', '@r/streaming': '1' },
      optionalDependencies: { '@r/comp-arm': '1', '@r/comp-x64': '1' },
      peerDependencies: { react: '*' },
    });
    writePkg(root, 'core', { dependencies: { leaf: '1' } });
    writePkg(root, 'leaf', {});
    writePkg(root, '@r/streaming', {});
    writePkg(root, '@r/comp-arm', {});
    writePkg(root, '@r/comp-x64', {});
    writePkg(root, 'react', {});
    const names = collectDependencyClosure({ roots: ['@r/renderer'], repoRoot: root, optionalFilter: (n) => n === '@r/comp-arm' }).map((p) => p.name);
    expect(names.sort()).toEqual(['@r/comp-arm', '@r/renderer', '@r/streaming', 'core', 'leaf']);
  });

  it('nests a differently-versioned dependency under the package that needs it', () => {
    const root = tmp();
    writePkg(root, 'a', { dependencies: { ws: '2' } });
    writePkg(root, 'ws', { version: '2' });
    const nested = path.join(root, 'node_modules', 'a', 'node_modules', 'ws');
    fs.mkdirSync(nested, { recursive: true });
    fs.writeFileSync(path.join(nested, 'package.json'), JSON.stringify({ name: 'ws', version: '1' }));
    writePkg(root, 'b', { dependencies: { ws: '2' } });
    const placements = collectDependencyClosure({ roots: ['a', 'b'], repoRoot: root });
    const dests = placements.map((p) => p.destRel).sort();
    expect(dests).toEqual(['node_modules/a', 'node_modules/a/node_modules/ws', 'node_modules/b', 'node_modules/ws']);
  });

  it('throws when a dependency cannot be found', () => {
    const root = tmp();
    writePkg(root, 'a', { dependencies: { missing: '1' } });
    expect(() => collectDependencyClosure({ roots: ['a'], repoRoot: root })).toThrow(/missing/);
  });
});

describe('stage listing and manifest', () => {
  it('rejects symlinks in the staged content', () => {
    const d = tmp();
    fs.writeFileSync(path.join(d, 'a.txt'), 'x');
    fs.symlinkSync('/etc', path.join(d, 'link'));
    expect(() => listStageFiles(d)).toThrow(/符號連結/);
  });

  it('builds a manifest that matches the contract and covers every file except manifest.json', () => {
    const d = tmp();
    for (const [rel, c] of Object.entries({
      'site/index.html': '<html/>',
      'worker/compose-worker.mjs': 'a',
      'worker/timeline.mjs': 'b',
      'node_modules/@remotion/renderer/package.json': '{}',
      'chrome-headless-shell/chrome': 'c',
      'node_modules/@remotion/compositor-darwin-arm64/ffmpeg': 'd',
    })) {
      fs.mkdirSync(path.dirname(path.join(d, rel)), { recursive: true });
      fs.writeFileSync(path.join(d, rel), c);
    }
    fs.writeFileSync(path.join(d, 'manifest.json'), '{}');
    const m = buildManifest({
      packVersion: '1.0.0',
      appVersionMin: '0.1.0',
      appVersionMax: null,
      templateHash: 'abcdef0123456789',
      remotionVersion: '4.0.547',
      chromeVersion: null,
      builtAt: '2026-12-06T00:00:00Z',
      entries: {
        site: 'site',
        worker: 'worker/compose-worker.mjs',
        timeline: 'worker/timeline.mjs',
        nodeModules: 'node_modules',
        chrome: 'chrome-headless-shell/chrome',
        ffmpeg: 'node_modules/@remotion/compositor-darwin-arm64/ffmpeg',
      },
      stageDir: d,
    });
    expect(VideoPackManifest.safeParse(m).success).toBe(true);
    expect(Object.keys(m.files)).toHaveLength(6);
    expect(m.files['site/index.html']!.size).toBe(7);
    expect(m.files['manifest.json']).toBeUndefined();
  });
});
