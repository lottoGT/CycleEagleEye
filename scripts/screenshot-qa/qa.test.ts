import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import { DecisionsClient } from '../../apps/server/src/ai/decisions.js';
import { collectImageFiles, parseSipsDimensions, prepareImageForApi } from './image.js';
import { getPresetQuestions } from './presets.js';
import { formatQaTable, parseQaArgs, runScreenshotQa } from './qa.js';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'cgel-qa-test-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('screenshot-qa CLI 參數與圖片處理', () => {
  it('可正確解析 preset、threshold、json 與多個檔案／資料夾', () => {
    const parsed = parseQaArgs([
      'a.png',
      'dir/',
      '--preset',
      'map3d',
      '--threshold',
      '0.75',
      '--json',
    ]);
    expect(parsed).toEqual({
      inputs: ['a.png', 'dir/'],
      preset: 'map3d',
      threshold: 0.75,
      json: true,
      resolution: 'high',
    });

    expect(() => parseQaArgs([])).toThrow();
    expect(() => parseQaArgs(['a.png', '--preset', 'invalid'])).toThrow();
    expect(() => parseQaArgs(['a.png', '--threshold', '1.5'])).toThrow();
  });

  it('collectImageFiles 支援 PNG 與 JPG 並過濾資料夾內其他檔案', () => {
    const dir = makeTempDir();
    const p1 = path.join(dir, '01.png');
    const p2 = path.join(dir, '02.JPG');
    const txt = path.join(dir, 'notes.txt');
    fs.writeFileSync(p1, 'png');
    fs.writeFileSync(p2, 'jpg');
    fs.writeFileSync(txt, 'text');

    const files = collectImageFiles([dir, p1]);
    expect(files).toEqual([p1, p2]);
    expect(() => collectImageFiles([txt])).toThrow('僅支援 PNG 與 JPG');
  });

  it('prepareImageForApi 在長邊超過 1600 px 時自動縮圖，未超過時直接讀取', async () => {
    const dir = makeTempDir();
    const smallPath = path.join(dir, 'small.png');
    const largePath = path.join(dir, 'large.jpg');
    fs.writeFileSync(smallPath, Buffer.from('small-bytes'));
    fs.writeFileSync(largePath, Buffer.from('large-bytes'));

    const small = await prepareImageForApi(smallPath, {
      deps: {
        execSips: async () => '  pixelWidth: 1280\n  pixelHeight: 720\n',
      },
    });
    expect(small.resized).toBe(false);
    expect(small.mimeType).toBe('image/png');
    expect(small.base64).toBe(Buffer.from('small-bytes').toString('base64'));

    const sipsCalls: string[][] = [];
    const large = await prepareImageForApi(largePath, {
      deps: {
        execSips: async (args) => {
          sipsCalls.push(args);
          if (args[0] === '-g') {
            return '  pixelWidth: 2880\n  pixelHeight: 1800\n';
          }
          const outIdx = args.indexOf('--out');
          if (outIdx >= 0 && args[outIdx + 1]) {
            fs.writeFileSync(args[outIdx + 1]!, Buffer.from('resized-bytes'));
          }
          return '';
        },
      },
    });
    expect(large.resized).toBe(true);
    expect(large.mimeType).toBe('image/jpeg');
    expect(large.base64).toBe(Buffer.from('resized-bytes').toString('base64'));
    expect(sipsCalls.some((c) => c[0] === '-Z' && c[1] === '1600')).toBe(true);
    expect(parseSipsDimensions('  pixelWidth: 390\n  pixelHeight: 844\n')).toEqual({
      width: 390,
      height: 844,
    });
  });
});

describe('screenshot-qa 評分與報表', () => {
  it('每個 preset 一次請求送出所有題目，超過門檻標 ❌ 並記錄失敗', async () => {
    const dir = makeTempDir();
    const okImg = path.join(dir, 'ok.png');
    const badImg = path.join(dir, 'bad.png');
    fs.writeFileSync(okImg, Buffer.from('ok'));
    fs.writeFileSync(badImg, Buffer.from('bad'));

    const sentPayloads: Array<{
      input: Array<{ type: string; mime_type?: string; data?: string; resolution?: string; text?: string }>;
      questions: Record<string, unknown>;
    }> = [];

    const okB64 = Buffer.from('ok').toString('base64');
    const decisions = new DecisionsClient({
      apiKey: 'fake-key-for-test',
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as (typeof sentPayloads)[number];
        sentPayloads.push(body);
        const isOk = body.input.some((c) => c.type === 'image' && c.data === okB64);
        const answers: Record<string, unknown> = {};
        for (const key of Object.keys(body.questions)) {
          const prob = !isOk && key === 'text_overlap' ? 0.91 : 0.08;
          answers[key] = { type: 'noul', noul: prob, confidence: 0.9 };
        }
        return new Response(JSON.stringify({ answers }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      },
    });

    const report = await runScreenshotQa({
      files: [okImg, badImg],
      preset: 'map3d',
      threshold: 0.6,
      decisions,
      imageDeps: { execSips: async () => '  pixelWidth: 1200\n  pixelHeight: 800\n' },
    });

    expect(sentPayloads).toHaveLength(2);
    expect(Object.keys(sentPayloads[0]!.questions)).toEqual(
      getPresetQuestions('map3d').map((q) => q.key),
    );
    expect(sentPayloads[0]!.input[0]).toMatchObject({
      type: 'image',
      mime_type: 'image/png',
      resolution: 'high',
    });

    expect(report.total).toBe(2);
    expect(report.passedCount).toBe(1);
    expect(report.failedCount).toBe(1);
    expect(report.anyFailed).toBe(true);
    expect(report.shots[0]!.passed).toBe(true);
    expect(report.shots[1]!.passed).toBe(false);
    expect(report.shots[1]!.failedKeys).toEqual(['text_overlap']);

    const table = formatQaTable(report);
    expect(table).toContain('ok.png');
    expect(table).toContain('bad.png');
    expect(table).toContain('0.91 ❌');
    expect(table).toContain('✅ 通過');
    expect(table).toContain('❌ 未通過');
  });

  it('沒有 GEMINI_API_KEY 時 CLI 印出提醒並正常結束（exit 0）', () => {
    const dir = makeTempDir();
    const img = path.join(dir, 'sample.png');
    fs.writeFileSync(img, Buffer.from('img'));

    const env = { ...process.env };
    delete env.GEMINI_API_KEY;

    const stdout = execFileSync(
      process.execPath,
      ['--import', 'tsx', 'scripts/screenshot-qa/index.ts', img],
      {
        cwd: path.resolve('.'),
        env,
        encoding: 'utf8',
      },
    );
    expect(stdout).toContain('圖片會送到 Google Gemini API，只用於測試截圖');
    expect(stdout).toContain('未設定 GEMINI_API_KEY');
  });
});
