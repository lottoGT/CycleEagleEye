import fs from 'node:fs';
import path from 'node:path';
import { extractTailLines } from './supervisorLogic.js';

export const DEFAULT_MAX_LOG_BYTES = 10 * 1024 * 1024; // 10 MB

/**
 * 若 log 檔案存在且大於等於 maxBytes，就改名為 <logPath>.1（覆蓋舊的 .1）。
 * 回傳是否有執行輪替。
 */
export function rotateLogIfNeeded(logPath: string, maxBytes: number = DEFAULT_MAX_LOG_BYTES): boolean {
  if (!fs.existsSync(logPath)) return false;
  const stat = fs.statSync(logPath);
  if (stat.size < maxBytes) return false;
  const backupPath = `${logPath}.1`;
  fs.renameSync(logPath, backupPath);
  return true;
}

export interface RotatingLogWriter {
  write(chunk: Buffer | string): void;
  close(): void;
}

/**
 * 建立支援大小輪替的日誌寫入器（寫入超過 maxBytes 時自動輪替成 .1 並續寫新檔）。
 */
export function createRotatingLogWriter(
  logPath: string,
  maxBytes: number = DEFAULT_MAX_LOG_BYTES,
): RotatingLogWriter {
  fs.mkdirSync(path.dirname(logPath), { recursive: true });
  rotateLogIfNeeded(logPath, maxBytes);

  let currentSize = fs.existsSync(logPath) ? fs.statSync(logPath).size : 0;
  let fd: number | null = fs.openSync(logPath, 'a');

  function reopenRotated(): void {
    if (fd !== null) {
      fs.closeSync(fd);
      fd = null;
    }
    const backupPath = `${logPath}.1`;
    if (fs.existsSync(logPath)) {
      fs.renameSync(logPath, backupPath);
    }
    fd = fs.openSync(logPath, 'a');
    currentSize = 0;
  }

  return {
    write(chunk: Buffer | string) {
      if (fd === null) return;
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
      if (currentSize > 0 && currentSize + buf.length > maxBytes) {
        reopenRotated();
      }
      if (fd === null) return;
      fs.writeSync(fd, buf);
      currentSize += buf.length;
    },
    close() {
      if (fd !== null) {
        fs.closeSync(fd);
        fd = null;
      }
    },
  };
}

/**
 * 讀取 log 檔最後 maxLines 行（只讀檔尾最多 64 KB，避免大檔佔記憶體）。
 */
export function readLastLogLines(logPath: string, maxLines: number = 50): string {
  if (!fs.existsSync(logPath)) return '';
  const stat = fs.statSync(logPath);
  if (stat.size === 0) return '';
  const readBytes = Math.min(stat.size, 64 * 1024);
  const start = stat.size - readBytes;
  const buf = Buffer.alloc(readBytes);
  const fd = fs.openSync(logPath, 'r');
  try {
    fs.readSync(fd, buf, 0, readBytes, start);
  } finally {
    fs.closeSync(fd);
  }
  return extractTailLines(buf.toString('utf8'), maxLines);
}
