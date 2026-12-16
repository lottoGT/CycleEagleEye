import { execFile } from 'node:child_process';
import net from 'node:net';
import { promisify } from 'node:util';
import { DEFAULT_PORT } from './config.js';

export function isValidPort(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1024 && value <= 65535;
}

export async function findFreePort(
  isFree: (port: number) => Promise<boolean>,
  start = DEFAULT_PORT + 1,
): Promise<number | null> {
  for (let port = start; port <= 65535; port++) {
    if (await isFree(port)) return port;
  }
  return null;
}

/** 確認能在本機監聽，僅釋放這次檢查自己建立的 socket。 */
export function isPortFree(port: number): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE') resolve(false);
      else reject(err);
    });
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
}

/** lsof 的 c 欄只含程式名稱，不讀命令列參數或路徑。 */
export async function listenerName(port: number): Promise<string | null> {
  try {
    const { stdout } = await promisify(execFile)(
      '/usr/sbin/lsof', ['-nP', '-a', '-iTCP:' + port, '-sTCP:LISTEN', '-Fc'], { timeout: 1500 },
    );
    return /^c([^/\r\n]+)$/m.exec(stdout)?.[1]?.trim() || null;
  } catch {
    return null;
  }
}
