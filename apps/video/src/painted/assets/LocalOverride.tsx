/**
 * 本機模型覆蓋（C 方案）：
 * - Node 渲染腳本會掃描 `apps/video/public/local-models/`（manifest.json 與 .glb），
 *   將存在的本機模型對照表透過 inputProps 傳進來，外層以 `LocalModelsProvider` 提供給全場景；
 * - 若該素材 id 有對應的本機 GLB，使用 Three.js 內建的 `GLTFLoader` 載入並自動縮放到
 *   底面中心 (0, 0, 0) 與目標 `heightM`；
 * - 若沒有本機模型（預設情境）或載入失敗，則直接渲染程式產生版本（`asset.Component`）。
 *
 * 本檔嚴格保持瀏覽器相容，不匯入任何 `node:*` 模組。
 */
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { continueRender, delayRender, staticFile } from 'remotion';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { AssetDefinition, AssetRenderProps } from './types.js';

export interface LocalModelManifestEntry {
  /** 對應素材庫 AssetDefinition.id（kebab-case） */
  id: string;
  /** 放在 apps/video/public/local-models/ 下的 .glb 檔名 */
  file: string;
  /** 來源網址（供本機記錄與歸屬查核） */
  sourceUrl: string;
  /** 授權條款（例如 CC0 1.0、CC-BY 4.0） */
  license: string;
}

/** assetId → public 相對路徑（例如 'local-models/wuling-monument.glb'）或完整 URL */
export type LocalModelsMap = Record<string, string>;

const LocalModelsContext = createContext<LocalModelsMap>({});

export function LocalModelsProvider({
  localModels,
  children,
}: {
  localModels?: LocalModelsMap;
  children: ReactNode;
}) {
  return (
    <LocalModelsContext.Provider value={localModels ?? {}}>
      {children}
    </LocalModelsContext.Provider>
  );
}

/** 讀取目前場景由 Node 端傳入的本機模型對照表 */
export function useLocalModels(): LocalModelsMap {
  return useContext(LocalModelsContext);
}

/** 查詢特定素材 id 是否有本機覆蓋路徑；沒有則回傳 null */
export function resolveLocalModelPath(
  assetId: string,
  localModels?: LocalModelsMap,
): string | null {
  if (!localModels) return null;
  const raw = localModels[assetId];
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * 解析 `apps/video/public/local-models/manifest.json` 並結合目錄內實際存在的 `.glb` 檔案，
 * 產出安全的 `LocalModelsMap`（純函式，方便 Node 腳本與單元測試共用）。
 */
export function parseLocalModelsManifest(
  rawManifest: unknown,
  existingFiles: readonly string[],
  publicPrefix = 'local-models',
): LocalModelsMap {
  const fileSet = new Set(existingFiles.filter((f) => f.toLowerCase().endsWith('.glb')));
  const map: LocalModelsMap = {};

  const entries: unknown[] = Array.isArray(rawManifest)
    ? rawManifest
    : rawManifest && typeof rawManifest === 'object' && Array.isArray((rawManifest as { models?: unknown }).models)
      ? (rawManifest as { models: unknown[] }).models
      : [];

  for (const item of entries) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Partial<LocalModelManifestEntry>;
    if (typeof rec.id !== 'string' || typeof rec.file !== 'string') continue;
    const safeFile = rec.file.replace(/^\/+/, '');
    // 阻擋路徑穿越，只接受同層 .glb 檔
    if (safeFile.includes('..') || safeFile.includes('/') || safeFile.includes('\\')) continue;
    if (!fileSet.has(safeFile)) continue;
    map[rec.id] = `${publicPrefix}/${safeFile}`;
  }

  // 若使用者直接放 `<asset-id>.glb` 而未寫在 manifest，也允許同名自動對應
  for (const file of fileSet) {
    if (file.includes('/') || file.includes('\\')) continue;
    const baseId = file.slice(0, -4);
    if (baseId && !map[baseId]) {
      map[baseId] = `${publicPrefix}/${file}`;
    }
  }

  return map;
}

/** 將載入的 GLB 場景正規化到底面中心 (0, 0, 0) 並依目標 heightM 等比例縮放 */
function normalizeGltfRoot(root: THREE.Object3D, targetHeightM: number): THREE.Group {
  const wrapper = new THREE.Group();
  const clone = root.clone(true);

  const box = new THREE.Box3().setFromObject(clone);
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  box.getSize(size);
  box.getCenter(center);

  const scale = size.y > 1e-4 ? targetHeightM / size.y : 1;
  clone.scale.multiplyScalar(scale);
  clone.position.set(
    -center.x * scale,
    -box.min.y * scale,
    -center.z * scale,
  );
  wrapper.add(clone);
  return wrapper;
}

function resolveFetchUrl(modelPath: string): string {
  if (/^(https?:|data:|blob:|\/)/i.test(modelPath)) {
    return modelPath;
  }
  return staticFile(modelPath);
}

function LocalGlbAsset({
  modelPath,
  asset,
  renderProps,
}: {
  modelPath: string;
  asset: AssetDefinition;
  renderProps: AssetRenderProps;
}) {
  const [loadedGroup, setLoadedGroup] = useState<THREE.Group | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const handle = delayRender(`Loading local GLB model: ${asset.id}`);
    const loader = new GLTFLoader();
    const url = resolveFetchUrl(modelPath);

    loader.load(
      url,
      (gltf) => {
        if (cancelled) return;
        setLoadedGroup(normalizeGltfRoot(gltf.scene, asset.heightM));
        setFailed(false);
        continueRender(handle);
      },
      undefined,
      () => {
        if (cancelled) return;
        setFailed(true);
        continueRender(handle);
      },
    );

    return () => {
      cancelled = true;
      continueRender(handle);
    };
  }, [asset.heightM, asset.id, modelPath]);

  if (failed) {
    const FallbackComponent = asset.Component;
    return <FallbackComponent {...renderProps} />;
  }

  if (!loadedGroup) return null;
  return <primitive object={loadedGroup} />;
}

export interface LocalOverrideProps {
  asset: AssetDefinition;
  renderProps: AssetRenderProps;
  /** 可選：直接覆蓋 context 中的本機模型表 */
  localModels?: LocalModelsMap;
}

/**
 * 優先使用本機 GLB，沒有本機模型時直接渲染程式產生版本（C 方案）。
 */
export function LocalOverride({ asset, renderProps, localModels }: LocalOverrideProps) {
  const ctxModels = useLocalModels();
  const effectiveMap = localModels ?? ctxModels;
  const modelPath = resolveLocalModelPath(asset.id, effectiveMap);

  if (!modelPath) {
    const ProceduralComponent = asset.Component;
    return <ProceduralComponent {...renderProps} />;
  }

  return <LocalGlbAsset modelPath={modelPath} asset={asset} renderProps={renderProps} />;
}
