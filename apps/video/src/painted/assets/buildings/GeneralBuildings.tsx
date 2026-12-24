/**
 * 一般建築素材（9 種，手繪水彩動畫風、無粗黑描邊、絕無任何品牌商標或字樣）：
 * 1. ConvenienceStore（便利商店通用款）
 * 2. BetelNutStand（檳榔攤：玻璃小亭＋霓虹燈條）
 * 3. TownhouseClassic（透天厝・經典三層：騎樓＋鐵窗＋頂樓水塔）
 * 4. TownhouseBalcony（透天厝・綠意陽台：突出陽台＋植栽盆景）
 * 5. TownhouseCorner（透天厝・轉角四層：條紋雨棚＋太陽能熱水器）
 * 6. WaysideTemple（小廟：燕尾屋脊＋燈籠＋金爐）
 * 7. GasStation（加油站通用款：大雨棚＋加油島＋值班室）
 * 8. TinRoofFarmhouse（鐵皮屋農舍：雙坡浪板頂＋鐵捲門＋渦輪通風球）
 * 9. ApartmentBuilding（公寓大樓：5–7 層依 seed 變化）
 *
 * 座標慣例：原點在底面中心 (0, 0, 0)，+Y 向上，正面朝 +Z。
 */
import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import type { AssetRenderProps } from '../types.js';
import {
  createPainterlyMaterial,
  getBetelSignTexture,
  getRoofRibTexture,
  getStoneTexture,
  getStuccoTexture,
  getTileFacadeTexture,
  getWindowTexture,
  getWoodPlankTexture,
  pickBySeed,
  randBySeed,
} from './buildingMaterials.js';
import {
  AcUnit,
  BeveledBlock,
  GableRoof,
  RooftopWaterTank,
  SoftGroundShadow,
  StripedAwning,
  SwallowtailRoof,
} from './buildingPrimitives.js';

function useDisposeMaterials(mats: Record<string, THREE.Material>) {
  useEffect(
    () => () => {
      Object.values(mats).forEach((m) => m.dispose());
    },
    [mats],
  );
}

// ───────────────────────── 1. 便利商店（通用款，無品牌） ─────────────────────────

const CONVENIENCE_ACCENTS = [
  { main: '#3d9991', sub: '#f0b857' }, // 湖水綠＋暖杏黃
  { main: '#4d8bc2', sub: '#e9966b' }, // 天空藍＋柔橘杏
  { main: '#5b9468', sub: '#f2ca68' }, // 苔蘚綠＋奶油黃
  { main: '#c97867', sub: '#5c9cad' }, // 暖陶紅＋灰藍
] as const;

export function ConvenienceStore({ seed }: AssetRenderProps) {
  const accent = pickBySeed(CONVENIENCE_ACCENTS, seed, 11);
  const signOnRight = randBySeed(seed, 23) > 0.5;

  const mats = useMemo(() => {
    const wallTex = getStuccoTexture('#f4efe3', '#d9ceb8', seed);
    const winTex = getWindowTexture('#8ec4d8', '#ffe9b8', seed);
    return {
      pad: createPainterlyMaterial('#cfd4d0'),
      wall: createPainterlyMaterial('#f5f1e6', { map: wallTex }),
      fascia: createPainterlyMaterial('#faf7ef'),
      stripeMain: createPainterlyMaterial(accent.main),
      stripeSub: createPainterlyMaterial(accent.sub),
      glass: createPainterlyMaterial('#d9f0f7', { map: winTex }),
      frame: createPainterlyMaterial('#5a6b78'),
      interior: createPainterlyMaterial('#fff0cc', { emissive: '#ffdf9e', emissiveIntensity: 0.28 }),
      shelf: createPainterlyMaterial('#d69e6a'),
      roof: createPainterlyMaterial('#b6bec4'),
      metal: createPainterlyMaterial('#8896a0'),
    };
  }, [accent.main, accent.sub, seed]);
  useDisposeMaterials(mats);

  const signX = signOnRight ? 4.45 : -4.45;

  return (
    <group>
      <SoftGroundShadow width={9.6} depth={7.6} />

      {/* 人行道與地台基座 */}
      <BeveledBlock size={[8.8, 0.22, 6.8]} position={[0, 0.11, 0]} bevel={0.05} material={mats.pad} />

      {/* 建築主體（原點在底面中心，高度約 4.0m） */}
      <BeveledBlock size={[8.1, 3.65, 5.9]} position={[0, 2.04, -0.15]} bevel={0.1} material={mats.wall} />

      {/* 大片正面暖光落地櫥窗與自動門 */}
      <mesh position={[0, 1.55, 2.82]} material={mats.glass}>
        <boxGeometry args={[6.9, 2.25, 0.08]} />
      </mesh>
      {/* 櫥窗框與中央玻璃門分隔 */}
      {[-3.45, -1.1, 1.1, 3.45].map((x, i) => (
        <mesh key={i} position={[x, 1.55, 2.86]} material={mats.frame}>
          <boxGeometry args={[0.1, 2.3, 0.1]} />
        </mesh>
      ))}
      <mesh position={[0, 2.68, 2.86]} material={mats.frame}>
        <boxGeometry args={[7.0, 0.1, 0.1]} />
      </mesh>
      {/* 自動門入口墊 */}
      <mesh position={[0, 0.24, 2.98]} material={mats.frame}>
        <boxGeometry args={[2.1, 0.04, 0.52]} />
      </mesh>
      {/* 窗內柔和貨架剪影（透出生活感） */}
      {[-2.35, 2.35].map((x, i) => (
        <mesh key={i} position={[x, 1.1, 2.66]} material={mats.shelf}>
          <boxGeometry args={[1.45, 1.15, 0.12]} />
        </mesh>
      ))}
      <mesh position={[0, 2.35, 2.68]} material={mats.interior}>
        <boxGeometry args={[6.5, 0.2, 0.08]} />
      </mesh>

      {/* 側面副櫥窗 */}
      <mesh position={[4.06, 1.65, 0.35]} material={mats.glass}>
        <boxGeometry args={[0.08, 1.9, 3.2]} />
      </mesh>
      <mesh position={[-4.06, 1.65, 0.35]} material={mats.glass}>
        <boxGeometry args={[0.08, 1.9, 3.2]} />
      </mesh>

      {/* 招牌簷帶與無字雙色色條（環繞正面與左右側） */}
      <BeveledBlock size={[8.6, 0.96, 6.45]} position={[0, 3.56, 0.05]} bevel={0.09} material={mats.fascia} />
      <mesh position={[0, 3.74, 3.29]} material={mats.stripeMain}>
        <boxGeometry args={[8.54, 0.24, 0.05]} />
      </mesh>
      <mesh position={[0, 3.42, 3.29]} material={mats.stripeSub}>
        <boxGeometry args={[8.54, 0.16, 0.05]} />
      </mesh>
      {/* 側面同色色帶 */}
      {([-1, 1] as const).map((side) => (
        <group key={side} position={[side * 4.31, 0, 0.05]}>
          <mesh position={[0, 3.74, 0]} material={mats.stripeMain}>
            <boxGeometry args={[0.05, 0.24, 6.38]} />
          </mesh>
          <mesh position={[0, 3.42, 0]} material={mats.stripeSub}>
            <boxGeometry args={[0.05, 0.16, 6.38]} />
          </mesh>
        </group>
      ))}

      {/* 側掛空白小招牌燈箱（不含任何文字或圖示） */}
      <group position={[signX, 3.45, 2.55]}>
        <mesh position={[signOnRight ? -0.2 : 0.2, 0, 0]} material={mats.metal}>
          <boxGeometry args={[0.38, 0.12, 0.12]} />
        </mesh>
        <BeveledBlock size={[0.26, 0.95, 0.85]} bevel={0.05} material={mats.fascia} />
        <mesh position={[0, 0.14, 0]} material={mats.stripeMain}>
          <boxGeometry args={[0.29, 0.22, 0.72]} />
        </mesh>
        <mesh position={[0, -0.14, 0]} material={mats.stripeSub}>
          <boxGeometry args={[0.29, 0.14, 0.72]} />
        </mesh>
      </group>

      {/* 屋頂女兒牆與冷氣設備 */}
      <BeveledBlock size={[7.7, 0.24, 5.5]} position={[0, 4.12, -0.15]} bevel={0.04} material={mats.roof} />
      <AcUnit position={[-2.2, 4.44, -1.2]} bodyMat={mats.fascia} grilleMat={mats.frame} />
      <AcUnit position={[-1.4, 4.44, -1.2]} bodyMat={mats.fascia} grilleMat={mats.frame} />
      <mesh position={[2.2, 4.34, -1.0]} material={mats.metal}>
        <cylinderGeometry args={[0.32, 0.36, 0.32, 10]} />
      </mesh>
    </group>
  );
}

// ───────────────────────── 2. 檳榔攤（三面透明鋁框玻璃屋＋扇形霓虹燈管＋超大通用字招牌＋三種配色變化） ─────────────────────────

const BETEL_STAND_VARIANTS = [
  {
    id: 'v0-green-pink',
    fanColors: ['#3dff72', '#ffffff', '#ff3b9a', '#3dff72', '#ffffff', '#ff3b9a', '#3dff72'] as const,
    frameA: '#ff3b9a', // 粉紅
    frameB: '#3dff72', // 亮綠
    frameC: '#35e4ff', // 電藍
    roofSign: { bgHex: '#12a64a', borderHex: '#ffee52', textHex: '#fff9f0', strokeHex: '#b81d2c', lines: ['檳榔', '菁仔'] },
    vertSign: { bgHex: '#e62264', borderHex: '#3dff72', textHex: '#fff566', strokeHex: '#182430', lines: ['包葉', '結冰水'] },
    tshirt: '#5496d6',
    signSide: -1 as const,
  },
  {
    id: 'v1-red-cyan',
    fanColors: ['#ff4055', '#ffffff', '#35e4ff', '#ff4055', '#ffffff', '#35e4ff', '#ff4055'] as const,
    frameA: '#35e4ff', // 電藍
    frameB: '#ff4055', // 鮮紅
    frameC: '#ffe14d', // 暖黃
    roofSign: { bgHex: '#d62839', borderHex: '#35e4ff', textHex: '#ffffff', strokeHex: '#1f2630', lines: ['菁仔', '檳榔'] },
    vertSign: { bgHex: '#1a75d2', borderHex: '#ff4d94', textHex: '#ffee55', strokeHex: '#142030', lines: ['結冰水', '包葉'] },
    tshirt: '#f08c54',
    signSide: 1 as const,
  },
  {
    id: 'v2-magenta-lime',
    fanColors: ['#55ff55', '#ffffff', '#ff44cc', '#ffffff', '#ff44cc', '#ffffff', '#55ff55'] as const,
    frameA: '#ff44cc', // 桃粉
    frameB: '#55ff55', // 螢光綠
    frameC: '#35e4ff', // 青藍
    roofSign: { bgHex: '#1d9e48', borderHex: '#ff44cc', textHex: '#ffee44', strokeHex: '#1b2824', lines: ['檳榔', '菁仔'] },
    vertSign: { bgHex: '#e63c2e', borderHex: '#ffee44', textHex: '#ffffff', strokeHex: '#1f2630', lines: ['包葉', '結冰水'] },
    tshirt: '#e8e4da',
    signSide: -1 as const,
  },
] as const;

export function BetelNutStand({ frame, fps, seed, night }: AssetRenderProps) {
  const variantIdx = Math.abs(seed) % BETEL_STAND_VARIANTS.length;
  const v = BETEL_STAND_VARIANTS[variantIdx]!;
  const t = frame / Math.max(1, fps);
  // 緩慢確定性霓虹明暗呼吸（白天保持高飽和自發光，無需增加任何動態光源）
  const pulseA = 0.84 + 0.16 * Math.sin(t * 2.8 + seed);
  const pulseB = 0.84 + 0.16 * Math.cos(t * 2.8 + seed * 0.7);

  const mats = useMemo(() => {
    const roofTex = getRoofRibTexture('#586c7d', '#3b4a56', seed);
    const roofSignTex = getBetelSignTexture({ id: `${v.id}-roof`, ...v.roofSign, vertical: false });
    const vertSignTex = getBetelSignTexture({ id: `${v.id}-vert`, ...v.vertSign, vertical: true });
    return {
      pad: createPainterlyMaterial('#c7cbc8'),
      aluminum: createPainterlyMaterial('#cdd4db'),
      basePanel: createPainterlyMaterial('#e7eceb'),
      baseTrim: createPainterlyMaterial('#a8b3bc'),
      interiorWall: createPainterlyMaterial('#f8f1e1'),
      // 三面透明玻璃（低不透明度看清室內櫃台、店員、貨架與冷氣）
      glass: new THREE.MeshLambertMaterial({
        color: '#c8f0fa',
        transparent: true,
        opacity: 0.15,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
      counter: createPainterlyMaterial('#d49a64'),
      shelf: createPainterlyMaterial('#8b6242'),
      acUnit: createPainterlyMaterial('#f2f4f0'),
      acVents: createPainterlyMaterial('#4c5a66'),
      stool: createPainterlyMaterial('#d95748'),
      roof: createPainterlyMaterial('#5e7384', { map: roofTex }),
      // 店員（一般 T 恤、自然簡潔造型）
      skin: createPainterlyMaterial('#f0c29e'),
      hair: createPainterlyMaterial('#2c2420'),
      tshirt: createPainterlyMaterial(v.tshirt),
      pants: createPainterlyMaterial('#3b4a5c'),
      // 室內無光源發光燈條
      ceilingLight: new THREE.MeshBasicMaterial({ color: '#fffbe0' }),
      // 自發光霓虹燈管核心（MeshBasicMaterial，白天也有強烈霓虹感、不新增動態光源）
      neonA: new THREE.MeshBasicMaterial({ color: v.frameA }),
      neonB: new THREE.MeshBasicMaterial({ color: v.frameB }),
      neonC: new THREE.MeshBasicMaterial({ color: v.frameC }),
      neonRed: new THREE.MeshBasicMaterial({ color: "#ff3030" }),
      neonWhite: new THREE.MeshBasicMaterial({ color: '#ffffff' }),
      // 低成本外層霓虹光暈殼
      glowA: new THREE.MeshBasicMaterial({ color: v.frameA, transparent: true, opacity: 0.34, depthWrite: false }),
      glowB: new THREE.MeshBasicMaterial({ color: v.frameB, transparent: true, opacity: 0.34, depthWrite: false }),
      glowC: new THREE.MeshBasicMaterial({ color: v.frameC, transparent: true, opacity: 0.32, depthWrite: false }),
      // 超大發光招牌燈箱（正反面皆自發光且文字正向不鏡像）
      roofSignFace: new THREE.MeshBasicMaterial({ map: roofSignTex }),
      vertSignFace: new THREE.MeshBasicMaterial({ map: vertSignTex }),
      signBoxFrame: createPainterlyMaterial('#3d4954'),
      jarA: createPainterlyMaterial('#e8684a'),
      jarB: createPainterlyMaterial('#49a864'),
      jarC: createPainterlyMaterial('#4a90d9'),
    };
  }, [seed, v]);
  useDisposeMaterials(mats);

  // 柔和脈動外層光暈
  const halo = night ? 0.5 : 0.21;
  mats.glowA.opacity = halo + 0.16 * pulseA;
  mats.glowB.opacity = halo + 0.16 * pulseB;
  mats.glowC.opacity = halo + 0.14 * pulseA;

  const fanMatFor = (hex: string) => {
    if (hex === '#ffffff') return { core: mats.neonWhite, glow: mats.glowB };
    if (hex === '#ff3030') return { core: mats.neonRed, glow: mats.glowA };
    if (hex === v.frameA) return { core: mats.neonA, glow: mats.glowA };
    if (hex === v.frameB) return { core: mats.neonB, glow: mats.glowB };
    return { core: mats.neonC, glow: mats.glowC };
  };

  const fanAngles = [-1.02, -0.68, -0.34, 0, 0.34, 0.68, 1.02];

  return (
    <group>
      <SoftGroundShadow width={4.6} depth={3.4} />

      {/* 水泥地墊 */}
      <BeveledBlock size={[3.4, 0.16, 2.55]} position={[0, 0.08, 0]} bevel={0.04} material={mats.pad} />

      {/* 玻璃屋下半部鋁框圍板 */}
      <BeveledBlock size={[2.55, 0.88, 2.05]} position={[0, 0.60, -0.05]} bevel={0.04} material={mats.basePanel} />
      <mesh position={[0, 1.04, 0.99]} material={mats.aluminum}>
        <boxGeometry args={[2.62, 0.09, 0.14]} />
      </mesh>
      <mesh position={[0, 0.24, 0.99]} material={mats.baseTrim}>
        <boxGeometry args={[2.58, 0.12, 0.06]} />
      </mesh>

      {/* 四角銀色鋁框立柱與玻璃窗上緣鋁框 */}
      {([
        [-1.24, -1.04],
        [1.24, -1.04],
        [-1.24, 0.94],
        [1.24, 0.94],
      ] as const).map(([x, z], i) => (
        <mesh key={i} position={[x, 1.48, z]} material={mats.aluminum}>
          <boxGeometry args={[0.10, 2.66, 0.10]} />
        </mesh>
      ))}
      {/* 滑窗鋁框中柱 */}
      <mesh position={[0.42, 1.88, 0.96]} material={mats.aluminum}>
        <boxGeometry args={[0.07, 1.66, 0.07]} />
      </mesh>
      <mesh position={[0, 2.72, 0.94]} material={mats.aluminum}>
        <boxGeometry args={[2.58, 0.10, 0.10]} />
      </mesh>

      {/* 三面透明玻璃（前、左、右）＋室內暖色背牆 */}
      <mesh position={[0, 1.88, 0.94]} material={mats.glass}>
        <boxGeometry args={[2.38, 1.62, 0.04]} />
      </mesh>
      <mesh position={[-1.24, 1.88, -0.05]} material={mats.glass}>
        <boxGeometry args={[0.04, 1.62, 1.88]} />
      </mesh>
      <mesh position={[1.24, 1.88, -0.05]} material={mats.glass}>
        <boxGeometry args={[0.04, 1.62, 1.88]} />
      </mesh>
      <mesh position={[0, 1.88, -1.04]} material={mats.interiorWall}>
        <boxGeometry args={[2.46, 1.68, 0.08]} />
      </mesh>

      {/* 室內家具：櫃台、椅子、背牆貨架、分離式冷氣與室內燈管 */}
      <BeveledBlock size={[2.18, 0.12, 0.62]} position={[0, 1.12, 0.56]} bevel={0.02} material={mats.counter} />
      {/* 室內高腳圓椅 */}
      <mesh position={[-0.18, 0.68, -0.18]} material={mats.stool}>
        <cylinderGeometry args={[0.20, 0.22, 0.62, 8]} />
      </mesh>
      {/* 背牆貨架與彩色罐盒 */}
      <mesh position={[-0.45, 1.72, -0.88]} material={mats.shelf}>
        <boxGeometry args={[1.35, 0.06, 0.24]} />
      </mesh>
      <mesh position={[-0.45, 1.36, -0.88]} material={mats.shelf}>
        <boxGeometry args={[1.35, 0.06, 0.24]} />
      </mesh>
      {[-0.92, -0.58, -0.22, 0.06].map((jx, ji) => (
        <mesh key={ji} position={[jx, 1.86, -0.86]} material={ji % 3 === 0 ? mats.jarA : ji % 3 === 1 ? mats.jarB : mats.jarC}>
          <boxGeometry args={[0.18, 0.22, 0.16]} />
        </mesh>
      ))}
      {/* 背牆上方白色分離式冷氣機 */}
      <BeveledBlock size={[1.18, 0.34, 0.26]} position={[0.15, 2.34, -0.88]} bevel={0.03} material={mats.acUnit} />
      <mesh position={[0.15, 2.26, -0.74]} material={mats.acVents}>
        <boxGeometry args={[0.96, 0.06, 0.03]} />
      </mesh>
      {/* 室內天花板發光日光燈管 */}
      <mesh position={[0, 2.66, 0.15]} material={mats.ceilingLight}>
        <boxGeometry args={[1.85, 0.07, 0.14]} />
      </mesh>

      {/* 坐於櫃台後穿一般 T 恤的店員（造型簡單自然） */}
      <group position={[-0.16, 0.96, -0.12]}>
        {/* 褲子與上半身素色 T 恤 */}
        <mesh position={[0, 0.12, 0.08]} material={mats.pants}>
          <boxGeometry args={[0.38, 0.26, 0.34]} />
        </mesh>
        <mesh position={[0, 0.48, 0]} material={mats.tshirt}>
          <boxGeometry args={[0.42, 0.48, 0.26]} />
        </mesh>
        {/* 雙臂自然放於櫃台 */}
        <mesh position={[-0.26, 0.42, 0.16]} rotation={[0.65, 0, 0]} material={mats.skin}>
          <cylinderGeometry args={[0.06, 0.055, 0.36, 7]} />
        </mesh>
        <mesh position={[0.26, 0.42, 0.16]} rotation={[0.65, 0, 0]} material={mats.skin}>
          <cylinderGeometry args={[0.06, 0.055, 0.36, 7]} />
        </mesh>
        {/* 頭部與俐落髮髻 */}
        <mesh position={[0, 0.88, 0.02]} material={mats.skin}>
          <sphereGeometry args={[0.16, 10, 8]} />
        </mesh>
        <mesh position={[0, 0.94, -0.02]} scale={[1.05, 0.95, 1.05]} material={mats.hair}>
          <sphereGeometry args={[0.165, 10, 8]} />
        </mesh>
        <mesh position={[0, 0.98, -0.17]} material={mats.hair}>
          <sphereGeometry args={[0.08, 8, 7]} />
        </mesh>
      </group>

      {/* 斜鐵皮遮雨屋頂 */}
      <group position={[0, 2.86, 0.02]} rotation={[0.10, 0, 0]}>
        <BeveledBlock size={[3.15, 0.18, 2.75]} bevel={0.04} material={mats.roof} />
      </group>

      {/* 門框與窗框粉紅／綠／藍三色霓虹燈條（含低成本外層光暈） */}
      {/* 前框上橫條（綠）＋下窗台條（粉紅）＋底邊條（藍） */}
      <mesh position={[0, 2.73, 1.03]} material={mats.neonB}><boxGeometry args={[2.56, 0.08, 0.08]} /></mesh>
      <mesh position={[0, 2.73, 1.03]} material={mats.glowB}><boxGeometry args={[2.64, 0.17, 0.17]} /></mesh>
      <mesh position={[0, 1.06, 1.05]} material={mats.neonA}><boxGeometry args={[2.64, 0.08, 0.08]} /></mesh>
      <mesh position={[0, 1.06, 1.05]} material={mats.glowA}><boxGeometry args={[2.72, 0.17, 0.17]} /></mesh>
      <mesh position={[0, 0.24, 1.03]} material={mats.neonC}><boxGeometry args={[2.56, 0.07, 0.07]} /></mesh>
      <mesh position={[0, 0.24, 1.03]} material={mats.glowC}><boxGeometry args={[2.64, 0.15, 0.15]} /></mesh>
      {/* 前左右立柱與兩側窗框霓虹條 */}
      {([-1, 1] as const).map((side) => (
        <group key={side}>
          <mesh position={[side * 1.30, 1.48, 0.98]} material={side < 0 ? mats.neonA : mats.neonC}>
            <boxGeometry args={[0.08, 2.58, 0.08]} />
          </mesh>
          <mesh position={[side * 1.30, 1.48, 0.98]} material={side < 0 ? mats.glowA : mats.glowC}>
            <boxGeometry args={[0.17, 2.64, 0.17]} />
          </mesh>
          <mesh position={[side * 1.31, 2.72, -0.04]} material={mats.neonA}>
            <boxGeometry args={[0.07, 0.07, 2.04]} />
          </mesh>
          <mesh position={[side * 1.31, 1.06, -0.04]} material={mats.neonB}>
            <boxGeometry args={[0.07, 0.07, 2.04]} />
          </mesh>
        </group>
      ))}

      {/* 屋頂招牌「放射狀扇形霓虹燈管」（7 根向外綻放，綠／白／紅粉交錯） */}
      <group position={[0, 3.86, 0.55]}>
        {fanAngles.map((ang, i) => {
          const len = i === 3 ? 1.62 : i === 2 || i === 4 ? 1.54 : 1.44;
          const fm = fanMatFor(i === 3 ? '#ff3030' : v.fanColors[i]!);
          return (
            <group key={i} rotation={[0, 0, ang]}>
              <mesh position={[0, len * 0.5, 0]} material={fm.core}>
                <cylinderGeometry args={[0.048, 0.048, len, 8]} />
              </mesh>
              <mesh position={[0, len * 0.5, 0]} material={fm.glow}>
                <cylinderGeometry args={[0.105, 0.105, len + 0.06, 8]} />
              </mesh>
            </group>
          );
        })}
      </group>

      {/* 屋頂超大發光橫向招牌（「檳榔 菁仔」正反面正向不鏡像，特寫清晰可讀） */}
      <group position={[0, 3.56, 1.02]}>
        <BeveledBlock size={[2.92, 1.12, 0.24]} bevel={0.03} material={mats.signBoxFrame} />
        <mesh position={[0, 0, 0.13]} material={mats.roofSignFace}>
          <planeGeometry args={[2.80, 1.02]} />
        </mesh>
        <mesh position={[0, 0, -0.13]} rotation={[0, Math.PI, 0]} material={mats.roofSignFace}>
          <planeGeometry args={[2.80, 1.02]} />
        </mesh>
      </group>

      {/* 側邊直立大型發光燈箱（「包葉 結冰水」雙面正向不鏡像，側面特寫與正面皆一目了然） */}
      <group position={[v.signSide * 1.88, 1.38, 0.72]} rotation={[0, v.signSide * -0.18, 0]}>
        {/* 底座鐵架 */}
        <mesh position={[0, -1.26, 0]} material={mats.signBoxFrame}>
          <boxGeometry args={[0.85, 0.12, 0.55]} />
        </mesh>
        <BeveledBlock size={[1.18, 2.38, 0.24]} bevel={0.04} material={mats.signBoxFrame} />
        <mesh position={[0, 0, 0.13]} material={mats.vertSignFace}>
          <planeGeometry args={[1.08, 2.26]} />
        </mesh>
        <mesh position={[0, 0, -0.13]} rotation={[0, Math.PI, 0]} material={mats.vertSignFace}>
          <planeGeometry args={[1.08, 2.26]} />
        </mesh>
      </group>
    </group>
  );
}

/** 窗帶、包邊與浪板共用素材原型，RoadsideModels 按材質合批。 */
function TinAddition({ roof, seed }: { roof: NonNullable<AssetRenderProps['roof']>; seed: number }) {
  const { x, y, z, width: w, depth: d } = roof;
  const mats = useMemo(() => ({
    sheet: createPainterlyMaterial(seed === 1 ? '#367ca5' : '#788997'),
    rib: createPainterlyMaterial(seed === 1 ? '#70aed1' : '#a3b4bc'),
    wall: createPainterlyMaterial('#e0ded1'),
    glass: createPainterlyMaterial('#48778b'),
  }), [seed]);
  useDisposeMaterials(mats);
  return (
    <group position={[x, y, z]}>
      <mesh position={[0, 0.98, 0]} material={mats.wall}>
        <boxGeometry args={[w - 0.42, 2, d - 0.42]} />
      </mesh>
      {[-1, 0, 1].map(i => (
        <mesh key={i} position={[i * w * 0.22, 1.14, d / 2 - 0.21]} material={mats.glass}>
          <boxGeometry args={[w * 0.20, 0.78, 0.06]} />
        </mesh>
      ))}
      <group position={[0, 2, 0]} rotation={[0.06, 0, 0]}>
        <mesh material={mats.sheet}><boxGeometry args={[w, 0.32, d]} /></mesh>
        {Array.from({ length: 21 }, (_, i) => (
          <mesh key={i} position={[(i - 10) * (w - 0.12) / 20, 0.165, 0]} material={mats.rib}>
            <boxGeometry args={[0.065, 0.072, d]} />
          </mesh>
        ))}
      </group>
    </group>
  );
}

// ───────────────────────── 3. 透天厝・經典三層（騎樓＋鐵窗＋水塔） ─────────────────────────

const TOWNHOUSE_CLASSIC_PALETTES = [
  { wall: '#e8d9c4', grout: '#b8a288', trim: '#b86e54', roof: '#5b7888' }, // 暖米二丁掛
  { wall: '#dfb9a4', grout: '#ab806b', trim: '#708491', roof: '#5a7665' }, // 柔和陶粉
  { wall: '#d6dfd3', grout: '#9ea99a', trim: '#c7885a', roof: '#607587' }, // 淡灰綠
] as const;

export function TownhouseClassic({ seed, roof }: AssetRenderProps) {
  const pal = pickBySeed(TOWNHOUSE_CLASSIC_PALETTES, seed, 53);
  const tankOnRight = randBySeed(seed, 59) > 0.5;

  const mats = useMemo(() => {
    const tileTex = getTileFacadeTexture(pal.wall, pal.grout, seed);
    const winTex = getWindowTexture('#6fa3bc', '#ffe6b0', seed);
    const roofTex = getRoofRibTexture(pal.roof, '#3b505d', seed);
    return {
      wall: createPainterlyMaterial(pal.wall, { map: tileTex }),
      cream: createPainterlyMaterial('#f2ece0'),
      trim: createPainterlyMaterial(pal.trim),
      glass: createPainterlyMaterial('#cbe5ef', { map: winTex }),
      shutter: createPainterlyMaterial('#b7c0c4'),
      iron: createPainterlyMaterial('#4b5d69'),
      roof: createPainterlyMaterial(pal.roof, { map: roofTex }),
      tank: createPainterlyMaterial('#cfd9df'),
      dark: createPainterlyMaterial('#495763'),
    };
  }, [pal.grout, pal.roof, pal.trim, pal.wall, seed]);
  useDisposeMaterials(mats);

  return (
    <group>
      <SoftGroundShadow width={6.0} depth={7.4} />

      {/* 1F 騎樓空間（退縮店門＋左右騎樓方柱） */}
      <BeveledBlock size={[5.1, 2.25, 5.2]} position={[0, 1.125, -0.75]} bevel={0.07} material={mats.cream} />
      {/* 騎樓兩側立柱 */}
      <BeveledBlock size={[0.56, 2.25, 0.58]} position={[-2.27, 1.125, 2.75]} bevel={0.05} material={mats.wall} />
      <BeveledBlock size={[0.56, 2.25, 0.58]} position={[2.27, 1.125, 2.75]} bevel={0.05} material={mats.wall} />
      {/* 1F 鐵捲門與玻璃入口 */}
      <mesh position={[-0.65, 1.05, 1.88]} material={mats.shutter}>
        <boxGeometry args={[2.5, 2.0, 0.08]} />
      </mesh>
      <mesh position={[1.38, 1.05, 1.88]} material={mats.glass}>
        <boxGeometry args={[1.15, 2.0, 0.08]} />
      </mesh>

      {/* 2F–3F 主體樓層 */}
      <BeveledBlock size={[5.2, 4.1, 6.45]} position={[0, 4.3, -0.1]} bevel={0.09} material={mats.wall} />

      {/* 2F 與 3F 陽台、雨庇與細緻鐵窗 */}
      {[2.95, 5.0].map((floorY, fIdx) => (
        <group key={fIdx} position={[0, floorY, 3.16]}>
          {/* 陽台底板與圍牆 */}
          <BeveledBlock size={[4.6, 0.18, 0.72]} position={[0, -0.58, 0.16]} bevel={0.03} material={mats.cream} />
          <BeveledBlock size={[4.5, 0.72, 0.16]} position={[0, -0.18, 0.45]} bevel={0.03} material={mats.trim} />
          {/* 窗戶 */}
          <mesh position={[-1.05, 0.45, -0.02]} material={mats.glass}>
            <boxGeometry args={[1.55, 1.08, 0.08]} />
          </mesh>
          <mesh position={[1.1, 0.45, -0.02]} material={mats.glass}>
            <boxGeometry args={[1.45, 1.08, 0.08]} />
          </mesh>
          {/* 台灣特色外推鐵窗（細緻淺灰藍鐵框） */}
          <group position={[-1.05, 0.45, 0.22]}>
            <mesh position={[0, 0.56, 0]} material={mats.iron}>
              <boxGeometry args={[1.66, 0.05, 0.36]} />
            </mesh>
            <mesh position={[0, -0.56, 0]} material={mats.iron}>
              <boxGeometry args={[1.66, 0.05, 0.36]} />
            </mesh>
            {[-0.78, -0.47, -0.16, 0.16, 0.47, 0.78].map((bx, i) => (
              <mesh key={i} position={[bx, 0, 0.16]} material={mats.iron}>
                <boxGeometry args={[0.035, 1.12, 0.035]} />
              </mesh>
            ))}
          </group>
          {/* 窗口小遮雨棚 */}
          <mesh position={[0, 1.12, 0.26]} rotation={[0.22, 0, 0]} material={mats.roof}>
            <boxGeometry args={[4.6, 0.08, 0.65]} />
          </mesh>
        </group>
      ))}

      {/* 側面小窗 */}
      {[-2.62, 2.62].map((sx, sIdx) => (
        <group key={sIdx}>
          <mesh position={[sx, 3.45, 0.2]} material={mats.glass}>
            <boxGeometry args={[0.06, 0.95, 1.1]} />
          </mesh>
          <mesh position={[sx, 5.45, 0.2]} material={mats.glass}>
            <boxGeometry args={[0.06, 0.95, 1.1]} />
          </mesh>
        </group>
      ))}

      {/* 頂樓女兒牆、加蓋小斜頂與不鏽鋼水塔 */}
      <BeveledBlock size={[5.28, 0.34, 6.52]} position={[0, 6.45, -0.1]} bevel={0.04} material={mats.cream} />
      {roof ? <TinAddition roof={roof} seed={seed} /> : (
        <group position={[0, 6.55, -1.05]}>
          <BeveledBlock size={[4.2, 0.82, 3.4]} position={[0, 0.41, 0]} bevel={0.05} material={mats.cream} />
          <mesh position={[0, 0.92, 0.05]} rotation={[0.12, 0, 0]} material={mats.roof}>
            <boxGeometry args={[4.6, 0.1, 3.9]} />
          </mesh>
        </group>
      )}
      <RooftopWaterTank
        position={[tankOnRight ? 1.45 : -1.45, 6.58, 1.65]}
        scale={0.85}
        tankMat={mats.tank}
        legMat={mats.dark}
      />
    </group>
  );
}

// ───────────────────────── 4. 透天厝・綠意陽台 ─────────────────────────

const TOWNHOUSE_BALCONY_PALETTES = [
  { wall: '#f3ead8', accent: '#c97b58', roof: '#b56348' }, // 奶油白＋紅瓦橘
  { wall: '#dce7df', accent: '#628f73', roof: '#4e7762' }, // 鼠尾草綠＋深綠簷
  { wall: '#e6e0ee', accent: '#7c8db3', roof: '#5b6f91' }, // 柔霧紫灰＋灰藍簷
] as const;

export function TownhouseBalcony({ seed, roof, externalUnits }: AssetRenderProps) {
  const pal = pickBySeed(TOWNHOUSE_BALCONY_PALETTES, seed, 71);
  const doorOnLeft = randBySeed(seed, 79) > 0.5;

  const mats = useMemo(() => {
    const stuccoTex = getStuccoTexture(pal.wall, '#c7baa4', seed);
    const winTex = getWindowTexture('#7cb2c9', '#ffeab8', seed);
    const woodTex = getWoodPlankTexture('#a46c49', '#6e452b', seed);
    const roofTex = getRoofRibTexture(pal.roof, '#6e3828', seed);
    return {
      wall: createPainterlyMaterial(pal.wall, { map: stuccoTex }),
      accent: createPainterlyMaterial(pal.accent),
      roof: createPainterlyMaterial(pal.roof, { map: roofTex }),
      wood: createPainterlyMaterial('#a8704c', { map: woodTex }),
      glass: createPainterlyMaterial('#d6edf5', { map: winTex }),
      pot: createPainterlyMaterial('#c57252'),
      leafA: createPainterlyMaterial('#4f9347'),
      leafB: createPainterlyMaterial('#70b14d'),
      flower: createPainterlyMaterial('#ffd870'),
      railing: createPainterlyMaterial('#5a6a74'),
      acBody: createPainterlyMaterial('#ecebe4'),
    };
  }, [pal.accent, pal.roof, pal.wall, seed]);
  useDisposeMaterials(mats);

  const doorX = doorOnLeft ? -1.15 : 1.15;
  const win1X = doorOnLeft ? 0.95 : -0.95;

  return (
    <group>
      <SoftGroundShadow width={5.6} depth={6.8} />

      {/* 建築主體（3 層柔和住宅） */}
      <BeveledBlock size={[4.85, 5.75, 5.85]} position={[0, 2.88, -0.2]} bevel={0.11} material={mats.wall} />

      {/* 1F 木門、斜簷雨庇與大片窗戶 */}
      <BeveledBlock size={[1.25, 1.95, 0.14]} position={[doorX, 1.0, 2.74]} bevel={0.04} material={mats.wood} />
      <mesh position={[doorX, 2.15, 3.05]} rotation={[0.28, 0, 0]} material={mats.roof}>
        <boxGeometry args={[1.65, 0.09, 0.72]} />
      </mesh>
      <mesh position={[win1X, 1.25, 2.74]} material={mats.glass}>
        <boxGeometry args={[1.65, 1.25, 0.08]} />
      </mesh>
      {/* 門口可愛小盆栽 */}
      <group position={[doorOnLeft ? -2.05 : 2.05, 0, 2.95]}>
        <mesh position={[0, 0.22, 0]} material={mats.pot}>
          <cylinderGeometry args={[0.22, 0.16, 0.44, 10]} />
        </mesh>
        <mesh position={[0, 0.56, 0]} material={mats.leafA}>
          <sphereGeometry args={[0.3, 10, 8]} />
        </mesh>
        <mesh position={[0.14, 0.68, 0.08]} material={mats.leafB}>
          <sphereGeometry args={[0.2, 8, 8]} />
        </mesh>
      </group>

      {/* 2F 與 3F 綠意陽台＋植栽花台 */}
      {[2.72, 4.45].map((y, idx) => (
        <group key={idx} position={[0, y, 2.78]}>
          {/* 陽台底板 */}
          <BeveledBlock size={[4.3, 0.16, 0.86]} position={[0, -0.35, 0.35]} bevel={0.04} material={mats.accent} />
          {/* 柔和鐵欄杆 */}
          <mesh position={[0, 0.28, 0.74]} material={mats.railing}>
            <boxGeometry args={[4.2, 0.06, 0.06]} />
          </mesh>
          {[-1.95, -1.3, -0.65, 0, 0.65, 1.3, 1.95].map((rx, i) => (
            <mesh key={i} position={[rx, -0.02, 0.74]} material={mats.railing}>
              <cylinderGeometry args={[0.025, 0.025, 0.62, 6]} />
            </mesh>
          ))}
          {/* 落地陽台門窗 */}
          <mesh position={[-0.75, 0.4, -0.04]} material={mats.glass}>
            <boxGeometry args={[1.75, 1.28, 0.08]} />
          </mesh>
          <mesh position={[1.15, 0.4, -0.04]} material={mats.glass}>
            <boxGeometry args={[1.35, 1.28, 0.08]} />
          </mesh>
          {/* 滿溢綠意花槽 */}
          <BeveledBlock
            size={[1.55, 0.28, 0.32]}
            position={[idx === 0 ? -1.1 : 1.05, 0.3, 0.74]}
            bevel={0.04}
            material={mats.pot}
          />
          {[-0.48, 0, 0.48].map((ox, bi) => (
            <group key={bi} position={[(idx === 0 ? -1.1 : 1.05) + ox, 0.56, 0.74]}>
              <mesh material={bi % 2 === 0 ? mats.leafA : mats.leafB}>
                <sphereGeometry args={[0.24 + (bi === 1 ? 0.06 : 0), 9, 8]} />
              </mesh>
              <mesh position={[0.08, 0.14, 0.14]} material={mats.flower}>
                <sphereGeometry args={[0.065, 6, 6]} />
              </mesh>
            </group>
          ))}
        </group>
      ))}

      {/* 外掛冷氣機 */}
      {!externalUnits && (
        <>
          <AcUnit position={[2.54, 3.1, 0.8]} rotationY={Math.PI / 2} bodyMat={mats.acBody} grilleMat={mats.railing} />
          <AcUnit position={[2.54, 4.8, 0.8]} rotationY={Math.PI / 2} bodyMat={mats.acBody} grilleMat={mats.railing} />
        </>
      )}

      {/* 柔和斜瓦雙坡屋頂 */}
      {roof ? <TinAddition roof={roof} seed={seed} /> : (
        <GableRoof
          width={5.0}
          depth={6.15}
          ridgeHeight={1.08}
          position={[0, 5.72, -0.2]}
          roofMat={mats.roof}
          gableMat={mats.wall}
        />
      )}
    </group>
  );
}

// ───────────────────────── 5. 透天厝・轉角四層 ─────────────────────────

const TOWNHOUSE_CORNER_PALETTES = [
  { wall: '#eae3d2', band: '#6c8aa3', awningA: '#d97a5b', awningB: '#faf5ea' },
  { wall: '#e2e6de', band: '#8a9978', awningA: '#4e8ea6', awningB: '#faf5ea' },
  { wall: '#ecd8cf', band: '#a87066', awningA: '#e0a54a', awningB: '#faf5ea' },
] as const;

export function TownhouseCorner({ seed, roof, externalUnits }: AssetRenderProps) {
  const pal = pickBySeed(TOWNHOUSE_CORNER_PALETTES, seed, 89);

  const mats = useMemo(() => {
    const tileTex = getTileFacadeTexture(pal.wall, '#b5ac9a', seed);
    const winTex = getWindowTexture('#7aaec4', '#ffebb8', seed);
    return {
      wall: createPainterlyMaterial(pal.wall, { map: tileTex }),
      band: createPainterlyMaterial(pal.band),
      cream: createPainterlyMaterial('#f5f1e6'),
      glass: createPainterlyMaterial('#d0eaf4', { map: winTex }),
      awningA: createPainterlyMaterial(pal.awningA),
      awningB: createPainterlyMaterial(pal.awningB),
      tank: createPainterlyMaterial('#d2dce3'),
      metal: createPainterlyMaterial('#596975'),
      solar: createPainterlyMaterial('#3d668f'),
    };
  }, [pal.awningA, pal.awningB, pal.band, pal.wall, seed]);
  useDisposeMaterials(mats);

  return (
    <group>
      <SoftGroundShadow width={6.8} depth={7.2} />

      {/* 4 層主體（寬 5.9、高 8.2、深 6.1） */}
      <BeveledBlock size={[5.9, 8.1, 6.1]} position={[0, 4.05, -0.15]} bevel={0.14} material={mats.wall} />

      {/* 1F 店面櫥窗與條紋無字雨棚 */}
      <mesh position={[0, 1.15, 2.92]} material={mats.glass}>
        <boxGeometry args={[4.8, 1.95, 0.08]} />
      </mesh>
      <mesh position={[2.97, 1.15, 0.45]} material={mats.glass}>
        <boxGeometry args={[0.08, 1.95, 3.8]} />
      </mesh>
      <StripedAwning
        width={5.4}
        depth={0.95}
        height={0.34}
        position={[0, 2.28, 2.9]}
        stripeMats={[mats.awningA, mats.awningB]}
      />

      {/* 2F–4F 水平裝飾帶與轉角採光窗帶 */}
      {[3.15, 5.05, 6.95].map((y, idx) => (
        <group key={idx}>
          {/* 樓層橫向裝飾線板 */}
          <BeveledBlock size={[6.08, 0.24, 6.26]} position={[0, y - 0.82, -0.15]} bevel={0.04} material={mats.band} />
          {/* 正面三連窗 */}
          {[-1.75, 0, 1.75].map((wx, wi) => (
            <mesh key={wi} position={[wx, y, 2.93]} material={mats.glass}>
              <boxGeometry args={[1.32, 1.05, 0.08]} />
            </mesh>
          ))}
          {/* 右側面轉角窗 */}
          {[-1.35, 0.75].map((wz, wi) => (
            <mesh key={wi} position={[2.98, y, wz]} material={mats.glass}>
              <boxGeometry args={[0.08, 1.05, 1.45]} />
            </mesh>
          ))}
          {/* 左側小冷氣 */}
          {!externalUnits && (
            <AcUnit
              position={[-3.08, y - 0.2, 0.8]}
              rotationY={-Math.PI / 2}
              bodyMat={mats.cream}
              grilleMat={mats.metal}
            />
          )}
        </group>
      ))}

      {/* 頂樓女兒牆、梯間、水塔與斜置太陽能熱水器 */}
      <BeveledBlock size={[6.05, 0.4, 6.25]} position={[0, 8.2, -0.15]} bevel={0.05} material={mats.cream} />
      {roof ? <TinAddition roof={roof} seed={seed} /> : (
        <BeveledBlock size={[2.1, 0.92, 2.2]} position={[-1.4, 8.62, -1.2]} bevel={0.05} material={mats.wall} />
      )}
      <RooftopWaterTank position={[1.7, 8.32, -1.35]} scale={0.78} tankMat={mats.tank} legMat={mats.metal} />

      {/* 太陽能熱水器（藍板＋集熱圓筒） */}
      <group position={[0.45, 8.52, 1.05]}>
        <mesh position={[0, 0.14, 0]} rotation={[0.42, 0, 0]} material={mats.solar}>
          <boxGeometry args={[1.7, 0.07, 1.1]} />
        </mesh>
        <mesh position={[0, 0.45, -0.45]} rotation={[0, 0, Math.PI / 2]} material={mats.tank}>
          <cylinderGeometry args={[0.17, 0.17, 1.65, 10]} />
        </mesh>
      </group>
    </group>
  );
}

// ───────────────────────── 6. 小廟（燕尾屋脊） ─────────────────────────

const TEMPLE_ROOF_PALETTES = [
  { tile: '#d46b38', ridge: '#e39a39', trim: '#f2c864' }, // 傳統暖橘琉璃瓦
  { tile: '#c98834', ridge: '#d6523a', trim: '#f5d276' }, // 金黃瓦＋朱紅脊
  { tile: '#4c8c6c', ridge: '#db9339', trim: '#e8c264' }, // 翡翠青瓦＋金脊
] as const;

export function WaysideTemple({ frame, fps, seed }: AssetRenderProps) {
  const pal = pickBySeed(TEMPLE_ROOF_PALETTES, seed, 103);
  const furnaceSide = randBySeed(seed, 109) > 0.5 ? 1 : -1;
  const t = frame / Math.max(1, fps);
  // 紅燈籠隨微風輕柔擺動（純由 frame 決定）
  const lanternSway = Math.sin(t * 2.4 + seed) * 0.09;

  const mats = useMemo(() => {
    const stoneTex = getStoneTexture('#b9b4a8', '#8b867a', seed);
    const tileTex = getRoofRibTexture(pal.tile, '#8a3d1f', seed);
    const wallTex = getStuccoTexture('#f2e6cf', '#d8c3a3', seed);
    return {
      stone: createPainterlyMaterial('#c2bdb1', { map: stoneTex }),
      wall: createPainterlyMaterial('#f4e8d2', { map: wallTex }),
      red: createPainterlyMaterial('#c84438'),
      darkWood: createPainterlyMaterial('#7d3528'),
      tile: createPainterlyMaterial(pal.tile, { map: tileTex, side: THREE.DoubleSide }),
      ridge: createPainterlyMaterial(pal.ridge),
      gold: createPainterlyMaterial(pal.trim),
      glow: createPainterlyMaterial('#ffe59c', { emissive: '#ffbf54', emissiveIntensity: 0.45 }),
      lantern: createPainterlyMaterial('#e0483a', { emissive: '#ff6438', emissiveIntensity: 0.35 }),
    };
  }, [pal.ridge, pal.tile, pal.trim, seed]);
  useDisposeMaterials(mats);

  return (
    <group>
      <SoftGroundShadow width={6.6} depth={6.2} />

      {/* 二層石砌台基與正面三階石梯 */}
      <BeveledBlock size={[5.4, 0.36, 4.9]} position={[0, 0.18, -0.1]} bevel={0.05} material={mats.stone} />
      <BeveledBlock size={[4.75, 0.28, 4.25]} position={[0, 0.5, -0.15]} bevel={0.04} material={mats.stone} />
      {[0, 1, 2].map((step) => (
        <BeveledBlock
          key={step}
          size={[1.95, 0.19, 0.42]}
          position={[0, 0.1 + step * 0.19, 2.58 - step * 0.3]}
          bevel={0.03}
          material={mats.stone}
        />
      ))}

      {/* 廟身主殿牆體 */}
      <BeveledBlock size={[3.65, 2.35, 2.95]} position={[0, 1.82, -0.58]} bevel={0.07} material={mats.wall} />
      {/* 牆裙朱紅底邊 */}
      <BeveledBlock size={[3.72, 0.55, 3.02]} position={[0, 0.92, -0.58]} bevel={0.04} material={mats.red} />

      {/* 正面廟門框、暖光內殿與圓拱窗 */}
      <BeveledBlock size={[1.45, 1.75, 0.16]} position={[0, 1.52, 0.92]} bevel={0.04} material={mats.darkWood} />
      <mesh position={[0, 1.48, 0.98]} material={mats.glow}>
        <boxGeometry args={[1.05, 1.48, 0.06]} />
      </mesh>
      {/* 無字紅金匾額 */}
      <BeveledBlock size={[1.38, 0.44, 0.12]} position={[0, 2.62, 0.98]} bevel={0.03} material={mats.darkWood} />
      <mesh position={[0, 2.62, 1.05]} material={mats.gold}>
        <boxGeometry args={[1.18, 0.28, 0.02]} />
      </mesh>

      {/* 四根朱紅龍柱（前廊兩根＋左右角柱） */}
      {([
        [-1.95, 1.45],
        [1.95, 1.45],
        [-1.95, -1.95],
        [1.95, -1.95],
      ] as const).map(([x, z], i) => (
        <group key={i} position={[x, 0.64, z]}>
          {/* 柱礎石鼓 */}
          <mesh position={[0, 0.14, 0]} material={mats.stone}>
            <cylinderGeometry args={[0.22, 0.26, 0.28, 10]} />
          </mesh>
          {/* 朱紅圓柱 */}
          <mesh position={[0, 1.32, 0]} material={mats.red}>
            <cylinderGeometry args={[0.14, 0.15, 2.18, 10]} />
          </mesh>
          {/* 金色柱頭 */}
          <mesh position={[0, 2.42, 0]} material={mats.gold}>
            <boxGeometry args={[0.36, 0.16, 0.36]} />
          </mesh>
        </group>
      ))}
      {/* 前廊紅橫樑 */}
      <BeveledBlock size={[4.25, 0.22, 0.24]} position={[0, 3.04, 1.45]} bevel={0.04} material={mats.red} />

      {/* 一對輕柔搖曳的紅宮燈 */}
      {([-1.12, 1.12] as const).map((lx, i) => (
        <group
          key={i}
          position={[lx, 2.94, 1.48]}
          rotation={[0, 0, lanternSway * (i === 0 ? 1 : -1)]}
        >
          <mesh position={[0, -0.14, 0]} material={mats.gold}>
            <cylinderGeometry args={[0.02, 0.02, 0.28, 6]} />
          </mesh>
          <mesh position={[0, -0.38, 0]} scale={[1, 1.18, 1]} material={mats.lantern}>
            <sphereGeometry args={[0.21, 12, 10]} />
          </mesh>
          <mesh position={[0, -0.64, 0]} material={mats.gold}>
            <cylinderGeometry args={[0.05, 0.03, 0.16, 6]} />
          </mesh>
        </group>
      ))}

      {/* 雙層飛簷與上翹燕尾屋脊 */}
      <SwallowtailRoof
        width={5.4}
        depth={4.7}
        height={1.42}
        position={[0, 3.12, -0.18]}
        tileMat={mats.tile}
        ridgeMat={mats.ridge}
        trimMat={mats.gold}
      />

      {/* 廟前小香爐（正中央）＋ 一側迷你金爐（依 seed 左右變換） */}
      <group position={[0, 0.64, 1.65]}>
        <mesh position={[0, 0.24, 0]} material={mats.stone}>
          <cylinderGeometry args={[0.22, 0.26, 0.44, 10]} />
        </mesh>
        <mesh position={[0, 0.52, 0]} material={mats.gold}>
          <cylinderGeometry args={[0.3, 0.24, 0.24, 10]} />
        </mesh>
      </group>

      <group position={[furnaceSide * 2.55, 0, 1.75]}>
        <mesh position={[0, 0.58, 0]} material={mats.red}>
          <cylinderGeometry args={[0.36, 0.44, 1.16, 8]} />
        </mesh>
        <mesh position={[0, 1.28, 0]} material={mats.tile}>
          <coneGeometry args={[0.56, 0.42, 8]} />
        </mesh>
        <mesh position={[0, 1.56, 0]} material={mats.gold}>
          <sphereGeometry args={[0.09, 8, 8]} />
        </mesh>
      </group>
    </group>
  );
}

// ───────────────────────── 7. 加油站（通用款，不放品牌） ─────────────────────────

const GAS_STATION_PALETTES = [
  { bandA: '#4e91bd', bandB: '#f2c85b' }, // 天藍＋暖黃
  { bandA: '#459688', bandB: '#f09a64' }, // 青綠＋柔橘
  { bandA: '#6485a8', bandB: '#e87d6b' }, // 霧藍＋珊瑚紅
] as const;

export function GasStation({ seed }: AssetRenderProps) {
  const pal = pickBySeed(GAS_STATION_PALETTES, seed, 127);
  const officeOnRight = randBySeed(seed, 131) > 0.5;

  const mats = useMemo(() => {
    const winTex = getWindowTexture('#86bed4', '#ffebb8', seed);
    const wallTex = getStuccoTexture('#f2efe6', '#d8d2c3', seed);
    return {
      apron: createPainterlyMaterial('#c9ced1'),
      island: createPainterlyMaterial('#adb5ba'),
      canopy: createPainterlyMaterial('#f6f4ee'),
      bandA: createPainterlyMaterial(pal.bandA),
      bandB: createPainterlyMaterial(pal.bandB),
      pillar: createPainterlyMaterial('#dde2e6'),
      pumpBody: createPainterlyMaterial('#f0ede6'),
      pumpAccent: createPainterlyMaterial(pal.bandA),
      dark: createPainterlyMaterial('#424e59'),
      officeWall: createPainterlyMaterial('#f3efe6', { map: wallTex }),
      glass: createPainterlyMaterial('#cde8f2', { map: winTex }),
      light: createPainterlyMaterial('#fff7d6', { emissive: '#ffebaa', emissiveIntensity: 0.5 }),
    };
  }, [pal.bandA, pal.bandB, seed]);
  useDisposeMaterials(mats);

  const officeX = officeOnRight ? 3.55 : -3.55;
  const canopyX = officeOnRight ? -1.15 : 1.15;

  return (
    <group>
      <SoftGroundShadow width={12.0} depth={9.0} />

      {/* 寬敞水泥場地 */}
      <BeveledBlock size={[11.2, 0.16, 8.2]} position={[0, 0.08, 0]} bevel={0.05} material={mats.apron} />

      {/* 大型雨棚結構 */}
      <group position={[canopyX, 0, 0.45]}>
        {/* 雨棚主體＋雙色通用簷帶（完全無字無商標） */}
        <BeveledBlock size={[8.1, 0.62, 5.9]} position={[0, 4.68, 0]} bevel={0.09} material={mats.canopy} />
        <mesh position={[0, 4.78, 2.97]} material={mats.bandA}>
          <boxGeometry args={[8.0, 0.24, 0.05]} />
        </mesh>
        <mesh position={[0, 4.5, 2.97]} material={mats.bandB}>
          <boxGeometry args={[8.0, 0.14, 0.05]} />
        </mesh>
        <mesh position={[0, 4.78, -2.97]} material={mats.bandA}>
          <boxGeometry args={[8.0, 0.24, 0.05]} />
        </mesh>
        {([-1, 1] as const).map((side) => (
          <mesh key={side} position={[side * 4.07, 4.78, 0]} material={mats.bandA}>
            <boxGeometry args={[0.05, 0.24, 5.8]} />
          </mesh>
        ))}

        {/* 棚底柔和照明燈板 */}
        {[-2.0, 2.0].map((lx, i) => (
          <mesh key={i} position={[lx, 4.35, 0]} material={mats.light}>
            <boxGeometry args={[1.6, 0.05, 3.6]} />
          </mesh>
        ))}

        {/* 兩座加油島、支柱與簡化油槍機台 */}
        {[-2.0, 2.0].map((ix, i) => (
          <group key={i} position={[ix, 0.16, 0]}>
            <BeveledBlock size={[1.15, 0.24, 4.4]} position={[0, 0.12, 0]} bevel={0.06} material={mats.island} />
            {/* 雨棚立柱 */}
            <BeveledBlock size={[0.42, 4.22, 0.42]} position={[0, 2.25, 0]} bevel={0.06} material={mats.pillar} />
            {/* 前後兩台加油機 */}
            {[-1.35, 1.35].map((pz, pi) => (
              <group key={pi} position={[0, 0.24, pz]}>
                <BeveledBlock size={[0.62, 1.38, 0.44]} position={[0, 0.69, 0]} bevel={0.05} material={mats.pumpBody} />
                <mesh position={[0, 1.14, 0]} material={mats.pumpAccent}>
                  <boxGeometry args={[0.65, 0.26, 0.46]} />
                </mesh>
                <mesh position={[0, 0.86, 0.23]} material={mats.dark}>
                  <boxGeometry args={[0.4, 0.24, 0.03]} />
                </mesh>
                <mesh position={[0, 0.86, -0.23]} material={mats.dark}>
                  <boxGeometry args={[0.4, 0.24, 0.03]} />
                </mesh>
              </group>
            ))}
          </group>
        ))}
      </group>

      {/* 一側小型值班室／便利結帳亭 */}
      <group position={[officeX, 0.16, -2.05]}>
        <BeveledBlock size={[3.35, 2.85, 3.1]} position={[0, 1.425, 0]} bevel={0.09} material={mats.officeWall} />
        <BeveledBlock size={[3.65, 0.28, 3.4]} position={[0, 2.94, 0.1]} bevel={0.05} material={mats.bandA} />
        <mesh position={[0, 1.45, 1.56]} material={mats.glass}>
          <boxGeometry args={[2.4, 1.5, 0.07]} />
        </mesh>
        <mesh position={[officeOnRight ? -1.68 : 1.68, 1.45, 0.2]} material={mats.glass}>
          <boxGeometry args={[0.07, 1.5, 1.85]} />
        </mesh>
      </group>
    </group>
  );
}

// ───────────────────────── 8. 鐵皮屋農舍（浪板頂＋鐵捲門＋渦輪通風球） ─────────────────────────

const FARMHOUSE_PALETTES = [
  { roof: '#4e7087', wall: '#ebe7dc', shutter: '#aeb9be' }, // 經典藍灰鐵皮頂
  { roof: '#4d785e', wall: '#efeae0', shutter: '#b5beb8' }, // 農舍墨綠鐵皮頂
  { roof: '#9c5649', wall: '#f0e7d8', shutter: '#c0b8ae' }, // 暖鏽紅鐵皮頂
] as const;

export function TinRoofFarmhouse({ frame, fps, seed }: AssetRenderProps) {
  const pal = pickBySeed(FARMHOUSE_PALETTES, seed, 149);
  const sidePorchDir = randBySeed(seed, 157) > 0.5 ? 1 : -1;
  const t = frame / Math.max(1, fps);
  // 屋頂不鏽鋼渦輪通風球緩慢轉動（純由 frame 決定）
  const ventRotY = t * 2.1 + seed;

  const mats = useMemo(() => {
    const roofTex = getRoofRibTexture(pal.roof, '#2f404d', seed);
    const wallTex = getRoofRibTexture(pal.wall, '#c7c1b4', seed + 3);
    const woodTex = getWoodPlankTexture('#b58254', '#785231', seed);
    const winTex = getWindowTexture('#79abc2', '#ffebb8', seed);
    return {
      pad: createPainterlyMaterial('#c5c6be'),
      wall: createPainterlyMaterial(pal.wall, { map: wallTex }),
      roof: createPainterlyMaterial(pal.roof, { map: roofTex }),
      shutter: createPainterlyMaterial(pal.shutter),
      frame: createPainterlyMaterial('#5a6770'),
      glass: createPainterlyMaterial('#cde6f0', { map: winTex }),
      wood: createPainterlyMaterial('#b88557', { map: woodTex }),
      metal: createPainterlyMaterial('#d0d9de'),
      drum: createPainterlyMaterial('#4c85a6'),
    };
  }, [pal.roof, pal.shutter, pal.wall, seed]);
  useDisposeMaterials(mats);

  return (
    <group>
      <SoftGroundShadow width={9.0} depth={7.0} />

      {/* 水泥墊高基座 */}
      <BeveledBlock size={[7.9, 0.24, 5.9]} position={[0, 0.12, 0]} bevel={0.05} material={mats.pad} />

      {/* 鐵皮農舍主體牆身 */}
      <BeveledBlock size={[7.2, 2.95, 5.1]} position={[0, 1.72, -0.15]} bevel={0.07} material={mats.wall} />

      {/* 正面寬幅鐵捲門 */}
      <BeveledBlock size={[3.0, 2.25, 0.14]} position={[-1.2, 1.38, 2.42]} bevel={0.03} material={mats.shutter} />
      {[0.65, 1.05, 1.45, 1.85, 2.2].map((ly, i) => (
        <mesh key={i} position={[-1.2, ly, 2.5]} material={mats.frame}>
          <boxGeometry args={[2.9, 0.035, 0.02]} />
        </mesh>
      ))}
      {/* 捲門上方鐵皮箱罩 */}
      <BeveledBlock size={[3.16, 0.3, 0.34]} position={[-1.2, 2.62, 2.52]} bevel={0.04} material={mats.roof} />

      {/* 右側小門與帶遮雨棚的窗戶 */}
      <BeveledBlock size={[0.98, 1.85, 0.1]} position={[1.35, 1.18, 2.42]} bevel={0.03} material={mats.wood} />
      <mesh position={[2.68, 1.62, 2.42]} material={mats.glass}>
        <boxGeometry args={[1.05, 0.92, 0.08]} />
      </mesh>
      <mesh position={[2.0, 2.38, 2.75]} rotation={[0.25, 0, 0]} material={mats.roof}>
        <boxGeometry args={[2.65, 0.08, 0.72]} />
      </mesh>

      {/* 雙坡浪板屋頂 */}
      <GableRoof
        width={7.4}
        depth={5.45}
        ridgeHeight={1.18}
        position={[0, 3.16, -0.15]}
        roofMat={mats.roof}
        gableMat={mats.wall}
      />

      {/* 屋頂兩顆旋轉渦輪通風球 */}
      {[-1.5, 1.5].map((vx, i) => (
        <group key={i} position={[vx, 4.02, 0.45]}>
          <mesh position={[0, 0.14, 0]} material={mats.metal}>
            <cylinderGeometry args={[0.16, 0.2, 0.28, 10]} />
          </mesh>
          <group position={[0, 0.38, 0]} rotation={[0, ventRotY + i * 1.1, 0]}>
            <mesh material={mats.metal}>
              <sphereGeometry args={[0.24, 10, 8]} />
            </mesh>
            {[0, Math.PI / 3, (2 * Math.PI) / 3].map((ang, bi) => (
              <mesh key={bi} rotation={[0, ang, 0]} material={mats.frame}>
                <boxGeometry args={[0.49, 0.22, 0.025]} />
              </mesh>
            ))}
          </group>
        </group>
      ))}

      {/* 農舍旁木箱與藍色蓄水桶（依 seed 放左或右側） */}
      <group position={[sidePorchDir * 3.95, 0, 1.05]}>
        <BeveledBlock size={[0.68, 0.56, 0.68]} position={[0, 0.28, 0.35]} bevel={0.03} material={mats.wood} />
        <BeveledBlock size={[0.58, 0.48, 0.58]} position={[0, 0.78, 0.35]} bevel={0.03} material={mats.wood} />
        <mesh position={[0, 0.45, -0.45]} material={mats.drum}>
          <cylinderGeometry args={[0.3, 0.3, 0.9, 12]} />
        </mesh>
      </group>
    </group>
  );
}

// ───────────────────────── 9. 公寓大樓（5–7 層） ─────────────────────────

const APARTMENT_PALETTES = [
  { wall: '#e8dfd0', grout: '#b8ac98', accent: '#987c68', balcony: '#f5f1e8' }, // 暖米杏磁磚
  { wall: '#e5d4ca', grout: '#b89b8d', accent: '#7b8a99', balcony: '#f4eee8' }, // 粉陶暖磚
  { wall: '#d8e0d8', grout: '#a2ae9f', accent: '#6b8577', balcony: '#eff2ec' }, // 柔和灰綠磚
  { wall: '#dce1e8', grout: '#a3aebc', accent: '#6d8299', balcony: '#f0f3f6' }, // 柔霧藍灰磚
] as const;

export function ApartmentBuilding({ seed, externalUnits }: AssetRenderProps) {
  const pal = pickBySeed(APARTMENT_PALETTES, seed, 173);
  // 5–7 層依 seed 決定（6 層為基準，5 層略低、7 層略高）
  const floors = 5 + (Math.abs(seed) % 3);
  const floorH = 2.02;
  const bodyH = floors * floorH;

  const mats = useMemo(() => {
    const tileTex = getTileFacadeTexture(pal.wall, pal.grout, seed);
    const winTex = getWindowTexture('#6fa2ba', '#ffe8b4', seed);
    return {
      wall: createPainterlyMaterial(pal.wall, { map: tileTex }),
      accent: createPainterlyMaterial(pal.accent),
      balcony: createPainterlyMaterial(pal.balcony),
      glass: createPainterlyMaterial('#cae5f0', { map: winTex }),
      stairGlass: createPainterlyMaterial('#b7dce0'),
      railing: createPainterlyMaterial('#5a6a75'),
      tank: createPainterlyMaterial('#d2dce2'),
      acBody: createPainterlyMaterial('#ecebe3'),
      leaf: createPainterlyMaterial('#5a984c'),
    };
  }, [pal.accent, pal.balcony, pal.grout, pal.wall, seed]);
  useDisposeMaterials(mats);

  return (
    <group>
      <SoftGroundShadow width={11.5} depth={9.5} />

      {/* 主樓體 */}
      <BeveledBlock
        size={[10.2, bodyH, 7.8]}
        position={[0, bodyH * 0.5, -0.25]}
        bevel={0.14}
        material={mats.wall}
      />

      {/* 1F 入口門廳雨棚與深色基座裝飾帶 */}
      <BeveledBlock size={[10.32, 1.9, 7.92]} position={[0, 0.95, -0.25]} bevel={0.08} material={mats.accent} />
      <BeveledBlock size={[2.75, 0.24, 1.15]} position={[0, 2.05, 4.15]} bevel={0.04} material={mats.balcony} />
      <mesh position={[0, 1.02, 3.74]} material={mats.glass}>
        <boxGeometry args={[2.0, 1.75, 0.08]} />
      </mesh>
      {[-3.35, 3.35].map((wx, i) => (
        <mesh key={i} position={[wx, 1.1, 3.74]} material={mats.glass}>
          <boxGeometry args={[2.1, 1.15, 0.08]} />
        </mesh>
      ))}

      {/* 中央直向樓梯間採光玻璃磚帶 */}
      <BeveledBlock
        size={[1.45, bodyH - 2.35, 0.14]}
        position={[0, 2.15 + (bodyH - 2.35) * 0.5, 3.68]}
        bevel={0.03}
        material={mats.stairGlass}
      />

      {/* 2F..頂層 左右兩戶陽台、窗戶、冷氣外機與零星盆栽 */}
      {Array.from({ length: floors - 1 }, (_, idx) => {
        const y = (idx + 1) * floorH + 0.95;
        return (
          <group key={idx} position={[0, y, 0]}>
            {/* 正面左右陽台 */}
            {([-2.95, 2.95] as const).map((bx, sideIdx) => (
              <group key={sideIdx} position={[bx, 0, 3.85]}>
                {/* 陽台板與前圍牆 */}
                <BeveledBlock size={[3.35, 0.14, 0.72]} position={[0, -0.64, 0.2]} bevel={0.03} material={mats.balcony} />
                <BeveledBlock size={[3.25, 0.62, 0.14]} position={[0, -0.26, 0.5]} bevel={0.03} material={mats.balcony} />
                <mesh position={[0, 0.12, 0.5]} material={mats.railing}>
                  <boxGeometry args={[3.25, 0.05, 0.05]} />
                </mesh>
                {/* 戶內雙窗 */}
                <mesh position={[-0.78, 0.25, -0.18]} material={mats.glass}>
                  <boxGeometry args={[1.15, 0.96, 0.08]} />
                </mesh>
                <mesh position={[0.78, 0.25, -0.18]} material={mats.glass}>
                  <boxGeometry args={[1.15, 0.96, 0.08]} />
                </mesh>
                {/* 零星冷氣室外機與陽台綠意（確定性分布） */}
                {!externalUnits && (idx + sideIdx + seed) % 2 === 0 && (
                  <AcUnit
                    position={[sideIdx === 0 ? -1.2 : 1.2, -0.35, 0.66]}
                    bodyMat={mats.acBody}
                    grilleMat={mats.railing}
                  />
                )}
                {(idx * 3 + sideIdx + seed) % 3 === 0 && (
                  <mesh position={[sideIdx === 0 ? 1.05 : -1.05, 0.22, 0.45]} material={mats.leaf}>
                    <sphereGeometry args={[0.24, 8, 7]} />
                  </mesh>
                )}
              </group>
            ))}

            {/* 左右山牆側窗 */}
            {([-5.12, 5.12] as const).map((sx, sIdx) => (
              <group key={sIdx}>
                <mesh position={[sx, 0.2, -1.9]} material={mats.glass}>
                  <boxGeometry args={[0.08, 0.95, 1.55]} />
                </mesh>
                <mesh position={[sx, 0.2, 1.25]} material={mats.glass}>
                  <boxGeometry args={[0.08, 0.95, 1.55]} />
                </mesh>
              </group>
            ))}
          </group>
        );
      })}

      {/* 頂樓女兒牆、樓梯間屋突與雙不鏽鋼水塔 */}
      <BeveledBlock size={[10.35, 0.48, 7.95]} position={[0, bodyH + 0.22, -0.25]} bevel={0.05} material={mats.balcony} />
      <BeveledBlock size={[3.1, 1.45, 3.0]} position={[0, bodyH + 0.92, -0.4]} bevel={0.08} material={mats.wall} />
      <BeveledBlock size={[3.3, 0.18, 3.2]} position={[0, bodyH + 1.68, -0.4]} bevel={0.04} material={mats.accent} />
      <RooftopWaterTank position={[-2.9, bodyH + 0.35, -1.6]} scale={0.95} tankMat={mats.tank} legMat={mats.railing} />
      <RooftopWaterTank position={[2.9, bodyH + 0.35, -1.6]} scale={0.95} tankMat={mats.tank} legMat={mats.railing} />
    </group>
  );
}
