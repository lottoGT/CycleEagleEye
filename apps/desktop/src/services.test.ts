import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { SUPERVISED_ENV } from '@cgel/shared';
import { describe, expect, it } from 'vitest';
import { resolveDesktopPaths } from './config.js';
import { buildServerLaunch, maybeStartBrouter } from './services.js';

async function listenInRange(start = 3960, end = 3999, create: () => net.Server): Promise<{ server: net.Server; port: number }> {
  for (let port = start; port <= end; port++) {
    const server = create();
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', resolve);
      });
      return { server, port };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw err;
    }
  }
  throw new Error('沒有可用的測試埠');
}

describe('buildServerLaunch', () => {
  it('用 node --import tsx 直接跑 server、帶 .env 與 CGEL_SUPERVISED=1', () => {
    const paths = resolveDesktopPaths('/repo', { CGEL_ENV_FILE: '/tmp/t.env' }, {});
    const spec = buildServerLaunch(paths, '/opt/homebrew/bin/node', { PATH: '/bin', PORT: '3650' }, 3650);
    expect(spec.command).toBe('/opt/homebrew/bin/node');
    expect(spec.args).toEqual(['--env-file-if-exists=/tmp/t.env', '--import', 'tsx', path.join('src', 'index.ts')]);
    expect(spec.cwd).toBe(path.join('/repo', 'apps', 'server'));
    expect(spec.env[SUPERVISED_ENV]).toBe('1');
    expect(spec.env.PORT).toBe('3650');
    expect(spec.port).toBe(3650);
  });
});

describe('maybeStartBrouter 外部服務辨識', () => {
  const paths = resolveDesktopPaths('/nonexistent-repo', {}, {});

  it('非 BRouter 的 HTTP 服務佔用時回傳 conflict', async () => {
    const { server, port } = await listenInRange(3960, 3999, () =>
      http.createServer((_req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('not brouter');
      }),
    );
    try {
      expect(await maybeStartBrouter(paths, port, {})).toEqual({ status: 'conflict' });
    } finally {
      (server as http.Server).closeAllConnections?.();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it('非 HTTP 的純 TCP 服務佔用時回傳 conflict', async () => {
    const sockets = new Set<net.Socket>();
    const { server, port } = await listenInRange(3960, 3999, () =>
      net.createServer((socket) => {
        sockets.add(socket);
        socket.on('error', () => {});
        socket.on('close', () => sockets.delete(socket));
        socket.end('NOT_HTTP\r\n');
      }),
    );
    try {
      expect(await maybeStartBrouter(paths, port, {})).toEqual({ status: 'conflict' });
    } finally {
      for (const s of sockets) s.destroy();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it('回應 BRouter OPTIONS 預檢特徵時沿用並回傳 already-running', async () => {
    const { server, port } = await listenInRange(3960, 3999, () =>
      http.createServer((req, res) => {
        if (req.method === 'OPTIONS' && req.url === '/brouter/profile') {
          res.writeHead(200, {
            'Content-Type': 'text/plain; charset=utf-8',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET, POST',
            'Access-Control-Allow-Headers': 'Content-Type',
          });
        } else {
          res.statusCode = 404;
        }
        res.end();
      }),
    );
    try {
      expect(await maybeStartBrouter(paths, port, {})).toEqual({ status: 'already-running' });
    } finally {
      (server as http.Server).closeAllConnections?.();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});
