// 小動物素材登記表（T-20261130-02）。
import type { AssetDefinition } from '../types.js';
import { makeProceduralAnimalLicense } from './animalPrimitives.js';
import { MynaFlock, PigeonFlock } from './birdFlocks.js';
import { FormosanMacaque, MaskedPalmCivet, RedBelliedSquirrel } from './mountainAnimals.js';
import { StrayCat, StrayDog } from './urbanAnimals.js';

export const ANIMAL_ASSETS: AssetDefinition[] = [
  {
    id: 'red-bellied-squirrel',
    kind: 'animal',
    nameZh: '赤腹松鼠',
    zones: ['mountain'],
    footprintM: { width: 2.2, depth: 2.6 },
    heightM: 4.2,
    reactDistanceM: 18,
    license: makeProceduralAnimalLicense([
      'https://zh.wikipedia.org/wiki/%E8%B5%A4%E8%85%B9%E6%9D%BE%E9%BC%A0',
    ]),
    Component: RedBelliedSquirrel,
  },
  {
    id: 'formosan-macaque',
    kind: 'animal',
    nameZh: '台灣獼猴',
    zones: ['mountain'],
    footprintM: { width: 1.8, depth: 2.0 },
    heightM: 2.2,
    reactDistanceM: 22,
    license: makeProceduralAnimalLicense([
      'https://zh.wikipedia.org/wiki/%E5%8F%B0%E7%81%A3%E7%8D%BC%E7%8C%B4',
    ]),
    Component: FormosanMacaque,
  },
  {
    id: 'masked-palm-civet',
    kind: 'animal',
    nameZh: '白鼻心',
    zones: ['mountain'],
    footprintM: { width: 3.0, depth: 2.6 },
    heightM: 1.4,
    reactDistanceM: 20,
    license: makeProceduralAnimalLicense([
      'https://zh.wikipedia.org/wiki/%E6%9E%9C%E5%AD%90%E7%8B%B8',
    ]),
    Component: MaskedPalmCivet,
  },
  {
    id: 'stray-cat',
    kind: 'animal',
    nameZh: '野貓',
    zones: ['urban'],
    footprintM: { width: 1.4, depth: 1.6 },
    heightM: 1.0,
    reactDistanceM: 18,
    license: makeProceduralAnimalLicense(),
    Component: StrayCat,
  },
  {
    id: 'stray-dog',
    kind: 'animal',
    nameZh: '野狗',
    zones: ['urban'],
    footprintM: { width: 1.5, depth: 2.2 },
    heightM: 1.4,
    reactDistanceM: 24,
    license: makeProceduralAnimalLicense(),
    Component: StrayDog,
  },
  {
    id: 'pigeon-flock',
    kind: 'animal',
    nameZh: '鴿子群',
    zones: ['plain', 'urban'],
    footprintM: { width: 7.0, depth: 8.0 },
    heightM: 8.5,
    license: makeProceduralAnimalLicense(),
    Component: PigeonFlock,
  },
  {
    id: 'myna-flock',
    kind: 'animal',
    nameZh: '八哥群',
    zones: ['plain'],
    footprintM: { width: 5.5, depth: 6.0 },
    heightM: 7.0,
    reactDistanceM: 22,
    license: makeProceduralAnimalLicense([
      'https://zh.wikipedia.org/wiki/%E5%85%AB%E5%93%A5',
    ]),
    Component: MynaFlock,
  },
];
