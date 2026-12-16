import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_WINDOW_HEIGHT,
  DEFAULT_WINDOW_WIDTH,
  loadWindowBounds,
  normalizeWindowBounds,
  saveWindowBounds,
} from './windowState.js';

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('normalizeWindowBounds', () => {
  const mainScreen = [{ x: 0, y: 0, width: 1920, height: 1080 }];

  it('無紀錄時回傳預設 1280x800', () => {
    expect(normalizeWindowBounds(null, mainScreen)).toEqual({
      width: DEFAULT_WINDOW_WIDTH,
      height: DEFAULT_WINDOW_HEIGHT,
    });
  });

  it('位置仍在螢幕內時保留 x/y/width/height', () => {
    expect(normalizeWindowBounds({ x: 120, y: 80, width: 1400, height: 900 }, mainScreen)).toEqual({
      x: 120,
      y: 80,
      width: 1400,
      height: 900,
    });
  });

  it('位置在已拔除的外接螢幕範圍時捨棄 x/y 但保留合法寬高', () => {
    expect(normalizeWindowBounds({ x: 3000, y: 100, width: 1400, height: 900 }, mainScreen)).toEqual({
      width: 1400,
      height: 900,
    });
  });

  it('寬高過小時夾到最小值', () => {
    expect(normalizeWindowBounds({ x: 0, y: 0, width: 100, height: 100 }, mainScreen)).toEqual({
      x: 0,
      y: 0,
      width: 640,
      height: 480,
    });
  });
});

describe('loadWindowBounds & saveWindowBounds', () => {
  it('可存檔再讀回，損壞 JSON 則退回預設值', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-desktop-win-'));
    tempDirs.push(dir);
    const file = path.join(dir, 'window-state.json');
    const displays = [{ x: 0, y: 0, width: 1920, height: 1080 }];

    saveWindowBounds(file, { x: 50, y: 60, width: 1200, height: 760 });
    expect(loadWindowBounds(file, displays)).toEqual({ x: 50, y: 60, width: 1200, height: 760 });

    fs.writeFileSync(file, '{broken', 'utf8');
    expect(loadWindowBounds(file, displays)).toEqual({ width: 1280, height: 800 });
  });
});
