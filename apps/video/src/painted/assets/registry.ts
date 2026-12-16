// 素材庫總表：建築、地標、小動物合在一起，依 id 查詢。
import { ANIMAL_ASSETS } from './animals/index.js';
import { BUILDING_ASSETS } from './buildings/index.js';
import type { AssetDefinition } from './types.js';

export const ALL_ASSETS: AssetDefinition[] = [...BUILDING_ASSETS, ...ANIMAL_ASSETS];

export function getAsset(id: string): AssetDefinition | undefined {
  return ALL_ASSETS.find((a) => a.id === id);
}
