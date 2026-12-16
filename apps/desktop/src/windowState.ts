import fs from 'node:fs';
import path from 'node:path';

export interface WindowBounds {
  x?: number;
  y?: number;
  width: number;
  height: number;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const DEFAULT_WINDOW_WIDTH = 1280;
export const DEFAULT_WINDOW_HEIGHT = 800;
export const MIN_WINDOW_WIDTH = 640;
export const MIN_WINDOW_HEIGHT = 480;

/**
 * 檢查並正規化記住的視窗大小與位置。
 * 若位置已不在任何目前螢幕工作區內（例如拔掉外接螢幕），只保留寬高並交由系統置中。
 */
export function normalizeWindowBounds(
  saved: Partial<WindowBounds> | null | undefined,
  displays: readonly Rect[],
): WindowBounds {
  const width =
    typeof saved?.width === 'number' && Number.isFinite(saved.width)
      ? Math.max(MIN_WINDOW_WIDTH, Math.round(saved.width))
      : DEFAULT_WINDOW_WIDTH;
  const height =
    typeof saved?.height === 'number' && Number.isFinite(saved.height)
      ? Math.max(MIN_WINDOW_HEIGHT, Math.round(saved.height))
      : DEFAULT_WINDOW_HEIGHT;

  const hasPosition =
    typeof saved?.x === 'number' &&
    Number.isFinite(saved.x) &&
    typeof saved?.y === 'number' &&
    Number.isFinite(saved.y);

  if (!hasPosition || displays.length === 0) {
    return { width, height };
  }

  const x = Math.round(saved.x!);
  const y = Math.round(saved.y!);
  const visible = displays.some((d) => {
    const overlapX = Math.min(x + width, d.x + d.width) - Math.max(x, d.x);
    const overlapY = Math.min(y + height, d.y + d.height) - Math.max(y, d.y);
    return overlapX >= 100 && overlapY >= 100;
  });

  return visible ? { x, y, width, height } : { width, height };
}

export function loadWindowBounds(filePath: string, displays: readonly Rect[]): WindowBounds {
  try {
    if (!fs.existsSync(filePath)) {
      return { width: DEFAULT_WINDOW_WIDTH, height: DEFAULT_WINDOW_HEIGHT };
    }
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<WindowBounds>;
    return normalizeWindowBounds(raw, displays);
  } catch {
    return { width: DEFAULT_WINDOW_WIDTH, height: DEFAULT_WINDOW_HEIGHT };
  }
}

export function saveWindowBounds(filePath: string, bounds: WindowBounds): void {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(bounds, null, 2), 'utf8');
  } catch {
    // 視窗位置存檔失敗不影響主流程
  }
}
