/**
 * 從 Poly Haven（https://polyhaven.com，全部 CC0 1.0 Public Domain）下載寫實黃昏風紀念片雛形所需素材。
 *
 * 下載目標：apps/video/public/local-assets/polyhaven/（已由 .gitignore 忽略，絕不進 git）
 * 僅下載圖片（HDRI、JPG 貼圖）與 3D 模型檔（GLTF + BIN + 模型貼圖），不下載任何執行檔。
 * 解析度使用 1k–2k，並檢查總大小嚴格控制在 300 MB 內，完成後寫出 manifest.json。
 *
 * 用法（repo 根目錄）：
 *   npx tsx apps/video/scripts/fetch-polyhaven.ts [--force]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const POLYHAVEN_API_BASE = 'https://api.polyhaven.com/files';
const USER_AGENT = 'cycle-god-eye-live/0.1 (realistic3d-prototype; CC0 asset fetcher)';
const MAX_TOTAL_BYTES = 300 * 1024 * 1024; // 300 MB 硬上限

export type PolyHavenAssetKind = 'hdri' | 'texture' | 'model';

export interface PolyHavenAssetSpec {
  id: string;
  role: string;
  type: PolyHavenAssetKind;
  resolution: '1k' | '2k';
  license: 'CC0';
  sourcePageUrl: string;
  /** 僅對 texture 有效：要抓取哪些 PBR 貼圖通道 */
  maps?: ReadonlyArray<'Diffuse' | 'nor_gl' | 'Rough'>;
}

/** 寫實黃昏風雛形固定素材清單（皆為 Poly Haven CC0，解析度 1k–2k，總量約 ~80 MB） */
export const POLYHAVEN_ASSETS: readonly PolyHavenAssetSpec[] = [
  {
    id: 'belfast_sunset_puresky',
    role: 'dusk-sky-hdri',
    type: 'hdri',
    resolution: '2k',
    license: 'CC0',
    sourcePageUrl: 'https://polyhaven.com/a/belfast_sunset_puresky',
  },
  {
    id: 'leafy_grass',
    role: 'terrain-grass',
    type: 'texture',
    resolution: '2k',
    license: 'CC0',
    sourcePageUrl: 'https://polyhaven.com/a/leafy_grass',
    maps: ['Diffuse', 'nor_gl', 'Rough'],
  },
  {
    id: 'cliff_side',
    role: 'terrain-rock',
    type: 'texture',
    resolution: '2k',
    license: 'CC0',
    sourcePageUrl: 'https://polyhaven.com/a/cliff_side',
    maps: ['Diffuse', 'nor_gl', 'Rough'],
  },
  {
    id: 'asphalt_02',
    role: 'road-asphalt',
    type: 'texture',
    resolution: '2k',
    license: 'CC0',
    sourcePageUrl: 'https://polyhaven.com/a/asphalt_02',
    maps: ['Diffuse', 'nor_gl', 'Rough'],
  },
  {
    id: 'searsia_lucida',
    role: 'foliage-tree',
    type: 'model',
    resolution: '1k',
    license: 'CC0',
    sourcePageUrl: 'https://polyhaven.com/a/searsia_lucida',
  },
  {
    id: 'pine_sapling_small',
    role: 'foliage-pine',
    type: 'model',
    resolution: '1k',
    license: 'CC0',
    sourcePageUrl: 'https://polyhaven.com/a/pine_sapling_small',
  },
  {
    id: 'shrub_02',
    role: 'foliage-shrub',
    type: 'model',
    resolution: '1k',
    license: 'CC0',
    sourcePageUrl: 'https://polyhaven.com/a/shrub_02',
  },
  {
    id: 'grass_medium_02',
    role: 'foliage-grass',
    type: 'model',
    resolution: '1k',
    license: 'CC0',
    sourcePageUrl: 'https://polyhaven.com/a/grass_medium_02',
  },
];

interface PolyHavenFileEntry {
  url: string;
  size?: number;
  md5?: string;
  include?: Record<string, { url: string; size?: number; md5?: string }>;
}

interface ManifestFileRecord {
  relPath: string;
  url: string;
  sizeBytes: number;
}

export interface PolyHavenManifestAsset {
  id: string;
  role: string;
  type: PolyHavenAssetKind;
  resolution: '1k' | '2k';
  url: string;
  sourcePageUrl: string;
  license: 'CC0';
  entryFile: string;
  files: ManifestFileRecord[];
  totalBytes: number;
}

export interface PolyHavenManifest {
  generatedAt: string;
  license: 'CC0';
  source: 'https://polyhaven.com';
  totalBytes: number;
  assets: PolyHavenManifestAsset[];
}

const ALLOWED_EXTS = new Set(['.hdr', '.exr', '.jpg', '.jpeg', '.png', '.gltf', '.glb', '.bin']);

function assertSafeAssetExt(filePath: string): void {
  const ext = path.extname(filePath).toLowerCase();
  if (!ALLOWED_EXTS.has(ext)) {
    throw new Error(`Refusing to download disallowed file extension: ${filePath}`);
  }
}

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT } });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} fetching ${url}`);
  }
  return (await res.json()) as T;
}

async function downloadFile(url: string, destPath: string, force: boolean): Promise<number> {
  assertSafeAssetExt(destPath);
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  if (!force && fs.existsSync(destPath)) {
    const st = fs.statSync(destPath);
    if (st.size > 0) return st.size;
  }
  const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT } });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} downloading ${url}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(destPath, buf);
  return buf.byteLength;
}

function fmtMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

async function main(): Promise<void> {
  const force = process.argv.includes('--force');
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const outRoot = path.resolve(scriptDir, '../public/local-assets/polyhaven');
  fs.mkdirSync(outRoot, { recursive: true });

  console.log(`[polyhaven] Target directory: ${outRoot}`);
  console.log(`[polyhaven] Assets queued: ${POLYHAVEN_ASSETS.length} (limit: ${fmtMb(MAX_TOTAL_BYTES)})`);

  const manifestAssets: PolyHavenManifestAsset[] = [];
  let grandTotalBytes = 0;

  for (const spec of POLYHAVEN_ASSETS) {
    console.log(`\n[polyhaven] Fetching metadata: ${spec.id} (${spec.type}, ${spec.resolution}) ...`);
    const meta = await fetchJson<Record<string, Record<string, Record<string, PolyHavenFileEntry>>>>(
      `${POLYHAVEN_API_BASE}/${spec.id}`,
    );

    const downloaded: ManifestFileRecord[] = [];
    let primaryUrl = spec.sourcePageUrl;
    let entryRelPath = '';

    if (spec.type === 'hdri') {
      const entry = meta.hdri?.[spec.resolution]?.hdr;
      if (!entry?.url) throw new Error(`HDRI ${spec.id} missing ${spec.resolution} hdr`);
      primaryUrl = entry.url;
      entryRelPath = `hdri/${spec.id}_${spec.resolution}.hdr`;
      const bytes = await downloadFile(entry.url, path.join(outRoot, entryRelPath), force);
      downloaded.push({ relPath: entryRelPath, url: entry.url, sizeBytes: bytes });
    } else if (spec.type === 'texture') {
      const maps = spec.maps ?? ['Diffuse', 'nor_gl', 'Rough'];
      for (const mapKey of maps) {
        const entry = meta[mapKey]?.[spec.resolution]?.jpg ?? meta[mapKey]?.[spec.resolution]?.png;
        if (!entry?.url) {
          throw new Error(`Texture ${spec.id} missing ${mapKey}/${spec.resolution}`);
        }
        const ext = path.extname(new URL(entry.url).pathname) || '.jpg';
        const relPath = `textures/${spec.id}/${mapKey.toLowerCase()}_${spec.resolution}${ext}`;
        if (mapKey === 'Diffuse') {
          primaryUrl = entry.url;
          entryRelPath = relPath;
        }
        const bytes = await downloadFile(entry.url, path.join(outRoot, relPath), force);
        downloaded.push({ relPath, url: entry.url, sizeBytes: bytes });
      }
    } else if (spec.type === 'model') {
      const entry = meta.gltf?.[spec.resolution]?.gltf;
      if (!entry?.url) throw new Error(`Model ${spec.id} missing ${spec.resolution} gltf`);
      primaryUrl = entry.url;
      const modelDir = `models/${spec.id}`;
      entryRelPath = `${modelDir}/${spec.id}_${spec.resolution}.gltf`;
      const gltfBytes = await downloadFile(entry.url, path.join(outRoot, entryRelPath), force);
      downloaded.push({ relPath: entryRelPath, url: entry.url, sizeBytes: gltfBytes });

      for (const [incRel, incInfo] of Object.entries(entry.include ?? {})) {
        const cleanRel = incRel.replace(/^\/+/, '');
        if (cleanRel.includes('..')) {
          throw new Error(`Unsafe include path in ${spec.id}: ${incRel}`);
        }
        const relPath = `${modelDir}/${cleanRel}`;
        const bytes = await downloadFile(incInfo.url, path.join(outRoot, relPath), force);
        downloaded.push({ relPath, url: incInfo.url, sizeBytes: bytes });
      }
    }

    const assetBytes = downloaded.reduce((s, f) => s + f.sizeBytes, 0);
    grandTotalBytes += assetBytes;
    if (grandTotalBytes > MAX_TOTAL_BYTES) {
      throw new Error(
        `Total Poly Haven download (${fmtMb(grandTotalBytes)}) exceeded limit (${fmtMb(MAX_TOTAL_BYTES)})`,
      );
    }

    console.log(`  -> ${spec.id}: ${downloaded.length} files, ${fmtMb(assetBytes)}`);
    manifestAssets.push({
      id: spec.id,
      role: spec.role,
      type: spec.type,
      resolution: spec.resolution,
      url: primaryUrl,
      sourcePageUrl: spec.sourcePageUrl,
      license: spec.license,
      entryFile: entryRelPath,
      files: downloaded,
      totalBytes: assetBytes,
    });
  }

  const manifest: PolyHavenManifest = {
    generatedAt: new Date().toISOString(),
    license: 'CC0',
    source: 'https://polyhaven.com',
    totalBytes: grandTotalBytes,
    assets: manifestAssets,
  };
  const manifestPath = path.join(outRoot, 'manifest.json');
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

  console.log(`\n[polyhaven] Done! Total size: ${fmtMb(grandTotalBytes)} (${grandTotalBytes} bytes)`);
  console.log(`[polyhaven] Manifest written to: ${manifestPath}`);
}

main().catch((err) => {
  console.error('[polyhaven] Failed:', err);
  process.exit(1);
});
