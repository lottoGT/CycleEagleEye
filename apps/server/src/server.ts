import fs from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createAdaptorServer } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { createApp } from './app.js';
import { config } from './config.js';
import { attachRoomSocket } from './room/ws.js';
import { createServices, type ServiceOptions, type Services } from './services.js';

export interface StartServerOptions {
  port?: number;
  hostname?: string;
  services?: Services;
  serviceOptions?: ServiceOptions;
  /** 正式環境同時供應 apps/web/dist */
  serveWeb?: boolean;
}

export interface RunningServer {
  server: Server;
  services: Services;
  port: number;
  url: string;
  close(): Promise<void>;
}

/** 建立並啟動 HTTP + WebSocket server。測試傳 port 0 取得隨機埠。 */
export async function startServer(opts: StartServerOptions = {}): Promise<RunningServer> {
  const services = opts.services ?? createServices(opts.serviceOptions);
  const app = createApp(services);

  // 正式環境：build 過的前端由同一個進程供應，Tailscale Funnel 只需要開一個埠。
  if (opts.serveWeb && fs.existsSync(config.webDistDir)) {
    app.use('*', serveStatic({ root: config.webDistDir }));
    app.get('*', serveStatic({ path: 'index.html', root: config.webDistDir }));
  }

  const server = createAdaptorServer({ fetch: app.fetch }) as Server;
  const wss = attachRoomSocket(server, services);
  services.room.start();
  services.video.start();
  // 安裝包版：第一次啟動在背景下載影片工具（已安裝就不連網；不擋其他功能）
  services.videoTools.ensure();
  services.scene.start();

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port ?? config.port, opts.hostname ?? config.host, () => resolve());
  });
  const port = (server.address() as AddressInfo).port;

  return {
    server,
    services,
    port,
    url: `http://127.0.0.1:${port}`,
    async close() {
      services.dispose();
      for (const client of wss.clients) client.terminate();
      wss.close();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
