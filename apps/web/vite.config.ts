import { cpSync, createReadStream, existsSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const SERVER = `http://127.0.0.1:${process.env.PORT ?? 3300}`;

/** Cesium 執行時需要的靜態資源，對應 src/features/god-eye/cesiumBase.ts 的 CESIUM_BASE_URL */
const CESIUM_URL = '/cesium/';
const CESIUM_DIRS = ['Workers', 'Assets', 'Widgets', 'ThirdParty'];

function cesiumBuildDir(): string {
  const require = createRequire(import.meta.url);
  let dir = path.dirname(require.resolve('cesium'));
  while (!existsSync(path.join(dir, 'package.json'))) dir = path.dirname(dir);
  return path.join(dir, 'Build', 'Cesium');
}

const MIME: Record<string, string> = {
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
  '.xml': 'application/xml',
};

/**
 * 開發時從 node_modules 供應 /cesium/*，建置時把同樣的目錄複製到 dist/cesium/。
 * 自己寫而不用 vite-plugin-static-copy，少一個相依套件。
 */
function cesiumAssets(): Plugin {
  let outDir = 'dist';
  return {
    name: 'cgel-cesium-assets',
    configResolved(cfg) {
      outDir = path.resolve(cfg.root, cfg.build.outDir);
    },
    configureServer(server) {
      const root = cesiumBuildDir();
      server.middlewares.use(CESIUM_URL, (req, res, next) => {
        const rel = decodeURIComponent((req.url ?? '/').split('?')[0]!).replace(/^\/+/, '');
        const file = path.resolve(root, rel);
        if (!file.startsWith(root + path.sep) || !existsSync(file) || !statSync(file).isFile()) return next();
        res.setHeader('Content-Type', MIME[path.extname(file)] ?? 'application/octet-stream');
        createReadStream(file).pipe(res);
      });
    },
    closeBundle() {
      const root = cesiumBuildDir();
      for (const d of CESIUM_DIRS) {
        cpSync(path.join(root, d), path.join(outDir, 'cesium', d), { recursive: true });
      }
    },
  };
}

// 開發時 web 在 5173，/api 與 /ws 轉給 3300 的 server；正式環境由 server 直接供應 dist。
export default defineConfig({
  plugins: [react(), cesiumAssets()],
  server: {
    port: 5173,
    host: '0.0.0.0',
    // 允許透過 Tailscale（*.ts.net）連進開發伺服器
    allowedHosts: ['.ts.net'],
    proxy: {
      '/api': SERVER,
      '/ws': { target: SERVER, ws: true },
      '/downloads': SERVER,
    },
  },
  build: {
    // Cesium 本身就超過預設的 500 kB 警告門檻，它只出現在 lazy 載入的 3D 頁面
    chunkSizeWarningLimit: 6000,
  },
});
