import { config } from './config.js';
import { getDb } from './db.js';
import { brouter } from './routes/brouterSetup.js';
import { startServer } from './server.js';
import { registerRestartHandler, registerRuntimePort } from './setup/restart.js';

const running = await startServer({ serveWeb: true });
registerRuntimePort(running.port);
console.log(`[server] http://${config.host}:${running.port} (WebSocket /ws)`);

if (config.brouterAutoStart) {
  void brouter.start().then(({ state }) => console.log(`[BRouter] 自動啟動檢查：${state}`));
}

let shuttingDown = false;
function shutdown(exitCode: number): void {
  if (shuttingDown) return;
  shuttingDown = true;
  void Promise.allSettled([running.close(), brouter.shutdown()])
    .finally(() => {
      try {
        getDb().close();
      } catch {
        // 資料庫可能尚未開啟或已關閉
      }
      process.exit(exitCode);
    });
}

registerRestartHandler((exitCode) => shutdown(exitCode));
process.once('exit', () => brouter.onExit());

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => shutdown(0));
}
