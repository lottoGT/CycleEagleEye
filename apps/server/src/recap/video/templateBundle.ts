/**
 * 紀念影片模板（apps/video）的打包：開發模式由 compose-worker 即時打包並快取，
 * 影片製作套件（scripts/video-pack）建置時用同一組設定預先打包。兩邊共用這裡，打包結果才會一致。
 *
 * 授權提醒：Remotion 不是 OSI 開源授權（個人、3 人以內公司免費），見 apps/video/src/index.ts。
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

function listFiles(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...listFiles(p));
    else out.push(p);
  }
  return out.sort();
}

/** 模板原始碼與共用契約的雜湊：沒改過就用快取的打包結果；套件的 manifest.templateHash 也是這個值 */
export function sourceHash(repoRoot: string): string {
  const h = createHash('sha1');
  const files = [
    ...listFiles(path.join(repoRoot, 'apps/video/src')),
    path.join(repoRoot, 'packages/shared/src/recap.ts'),
    path.join(repoRoot, 'packages/shared/src/recapScene.ts'),
    path.join(repoRoot, 'packages/shared/src/recapMap3d.ts'),
    path.join(repoRoot, 'packages/shared/src/recapDerivedRoute.ts'),
  ];
  for (const f of files) {
    if (fs.existsSync(f)) h.update(f).update(fs.readFileSync(f));
  }
  h.update(fs.readFileSync(path.join(repoRoot, 'apps/video/package.json')));
  return h.digest('hex').slice(0, 16);
}

/** 把 apps/video/src/index.ts 打包到 outDir（含 webpack 的 extensionAlias：專案的相對 import 都寫 .js，指向 .ts／.tsx 原始碼） */
export async function bundleTemplate(repoRoot: string, outDir: string, publicDir: string): Promise<void> {
  const { bundle } = await import('@remotion/bundler');
  await bundle({
    entryPoint: path.join(repoRoot, 'apps/video/src/index.ts'),
    outDir,
    publicDir,
    webpackOverride: (c) => ({
      ...c,
      resolve: { ...c.resolve, extensionAlias: { '.js': ['.tsx', '.ts', '.js'] } },
    }),
  });
}
