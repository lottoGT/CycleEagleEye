/**
 * 建築與地標素材庫登記表（T-20261130-01）：
 * - 9 種台灣沿線常見一般建築（`kind: 'building'`）
 * - 4 種台灣單車路線經典地標（`kind: 'landmark'`）
 * 全部以 Three.js 程式產生，無任何品牌商標或字樣；原點在底面中心，+Y 向上，正面朝 +Z。
 */
import type { AssetDefinition } from '../types.js';
import {
  ApartmentBuilding,
  BetelNutStand,
  ConvenienceStore,
  GasStation,
  TinRoofFarmhouse,
  TownhouseBalcony,
  TownhouseClassic,
  TownhouseCorner,
  WaysideTemple,
} from './GeneralBuildings.js';
import {
  GeographicCenterMonument,
  HighestConvenienceStore,
  TropicOfCancerMarker,
  WulingMonument,
} from './Landmarks.js';

const PROCEDURAL_LICENSE = 'MIT（本專案程式產生）';

export const BUILDING_ASSETS: AssetDefinition[] = [
  // ───────────────────────── 一般建築（9 種） ─────────────────────────
  {
    id: 'convenience-store',
    kind: 'building',
    nameZh: '便利商店',
    zones: ['urban', 'plain', 'mountain'],
    footprintM: { width: 9.0, depth: 7.0 },
    heightM: 4.5,
    license: {
      source: 'procedural',
      url: null,
      license: PROCEDURAL_LICENSE,
      references: [],
    },
    Component: ConvenienceStore,
  },
  {
    id: 'betel-nut-stand',
    kind: 'building',
    nameZh: '檳榔攤',
    zones: ['urban', 'plain'],
    footprintM: { width: 5.0, depth: 3.2 },
    heightM: 5.5,
    license: {
      source: 'procedural',
      url: null,
      license: PROCEDURAL_LICENSE,
      references: [],
    },
    Component: BetelNutStand,
  },
  {
    id: 'townhouse-classic',
    kind: 'building',
    nameZh: '透天厝（騎樓鐵窗）',
    zones: ['urban', 'plain'],
    footprintM: { width: 5.5, depth: 7.0 },
    heightM: 7.5,
    license: {
      source: 'procedural',
      url: null,
      license: PROCEDURAL_LICENSE,
      references: [],
    },
    Component: TownhouseClassic,
  },
  {
    id: 'townhouse-balcony',
    kind: 'building',
    nameZh: '透天厝（綠意陽台）',
    zones: ['urban', 'plain', 'mountain'],
    footprintM: { width: 5.2, depth: 6.5 },
    heightM: 6.8,
    license: {
      source: 'procedural',
      url: null,
      license: PROCEDURAL_LICENSE,
      references: [],
    },
    Component: TownhouseBalcony,
  },
  {
    id: 'townhouse-corner',
    kind: 'building',
    nameZh: '透天厝（轉角四層）',
    zones: ['urban', 'plain'],
    footprintM: { width: 6.4, depth: 6.8 },
    heightM: 9.2,
    license: {
      source: 'procedural',
      url: null,
      license: PROCEDURAL_LICENSE,
      references: [],
    },
    Component: TownhouseCorner,
  },
  {
    id: 'wayside-temple',
    kind: 'building',
    nameZh: '小廟（燕尾屋脊）',
    zones: ['plain', 'mountain', 'urban'],
    footprintM: { width: 6.2, depth: 5.8 },
    heightM: 5.4,
    license: {
      source: 'procedural',
      url: null,
      license: PROCEDURAL_LICENSE,
      references: [],
    },
    Component: WaysideTemple,
  },
  {
    id: 'gas-station',
    kind: 'building',
    nameZh: '加油站',
    zones: ['urban', 'plain', 'mountain'],
    footprintM: { width: 11.5, depth: 8.5 },
    heightM: 5.2,
    license: {
      source: 'procedural',
      url: null,
      license: PROCEDURAL_LICENSE,
      references: [],
    },
    Component: GasStation,
  },
  {
    id: 'tin-roof-farmhouse',
    kind: 'building',
    nameZh: '鐵皮屋農舍',
    zones: ['plain', 'mountain'],
    footprintM: { width: 8.5, depth: 6.5 },
    heightM: 4.6,
    license: {
      source: 'procedural',
      url: null,
      license: PROCEDURAL_LICENSE,
      references: [],
    },
    Component: TinRoofFarmhouse,
  },
  {
    id: 'apartment-building',
    kind: 'building',
    nameZh: '公寓大樓',
    zones: ['urban'],
    footprintM: { width: 11.0, depth: 9.0 },
    heightM: 14.5,
    license: {
      source: 'procedural',
      url: null,
      license: PROCEDURAL_LICENSE,
      references: [],
    },
    Component: ApartmentBuilding,
  },

  // ───────────────────────── 台灣地標（4 種） ─────────────────────────
  {
    id: 'highest-convenience-store',
    kind: 'landmark',
    nameZh: '最高小七（清境）',
    zones: ['mountain'],
    footprintM: { width: 10.5, depth: 8.0 },
    heightM: 5.8,
    license: {
      source: 'procedural',
      url: null,
      license: PROCEDURAL_LICENSE,
      references: [
        'https://zh.wikipedia.org/wiki/%E6%B8%85%E5%A2%83%E8%BE%B2%E5%A0%B4',
      ],
    },
    Component: HighestConvenienceStore,
  },
  {
    id: 'wuling-monument',
    kind: 'landmark',
    nameZh: '武嶺',
    zones: ['mountain'],
    footprintM: { width: 9.0, depth: 5.4 },
    heightM: 4.7,
    license: {
      source: 'procedural',
      url: null,
      license: PROCEDURAL_LICENSE,
      references: [
        'https://zh.wikipedia.org/wiki/%E6%AD%A6%E5%B6%BA',
      ],
    },
    Component: WulingMonument,
  },
  {
    id: 'geographic-center-monument',
    kind: 'landmark',
    nameZh: '台灣地理中心碑',
    zones: ['plain', 'mountain'],
    footprintM: { width: 6.6, depth: 4.8 },
    heightM: 5.6,
    license: {
      source: 'procedural',
      url: null,
      license: PROCEDURAL_LICENSE,
      references: [
        'https://zh.wikipedia.org/wiki/%E8%87%BA%E7%81%A3%E5%9C%B0%E7%90%86%E4%B8%AD%E5%BF%83',
        'https://www.sunmoonlake.gov.tw/',
      ],
    },
    Component: GeographicCenterMonument,
  },
  {
    id: 'tropic-of-cancer-marker',
    kind: 'landmark',
    nameZh: '北回歸線標誌',
    zones: ['plain'],
    footprintM: { width: 5.2, depth: 5.2 },
    heightM: 11.5,
    license: {
      source: 'procedural',
      url: null,
      license: PROCEDURAL_LICENSE,
      references: [
        'https://zh.wikipedia.org/wiki/%E5%8C%97%E5%9B%9E%E6%AD%B8%E7%B7%9A%E6%A8%99%E8%AA%8C',
      ],
    },
    Component: TropicOfCancerMarker,
  },
];
