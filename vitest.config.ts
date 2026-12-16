import os from 'node:os';
import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/*/src/**/*.test.ts', 'apps/*/src/**/*.test.{ts,tsx}', 'scripts/**/*.test.ts'],
    environment: 'node',
    // 安裝腳本與整合測試會開子程序，單跑 1–9 秒；全套並行時偶爾超過預設 5 秒
    testTimeout: 20_000,
    // 測試不可寫到真正的 data/；沒有自己開 :memory: 資料庫的測試會落在這個暫存目錄
    env: { DATA_DIR: path.join(os.tmpdir(), `cgel-test-${process.pid}`) },
  },
});
