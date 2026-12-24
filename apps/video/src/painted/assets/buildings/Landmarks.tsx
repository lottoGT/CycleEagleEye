/**
 * 台灣騎乘路線經典地標素材（4 種，手繪水彩動畫風、無粗黑描邊、絕無任何品牌商標或字樣）：
 * 1. HighestConvenienceStore（最高小七・清境：海拔 ~2050m 山區風格超商，橘綠紅三色帶暗示，絕無商標/文字/數字 7）
 * 2. WulingMonument（武嶺：紅瓦雙柱牌樓、觀景平台與望遠鏡）
 * 3. GeographicCenterMonument（台灣地理中心碑：埔里虎頭山下直立巨岩與金色直書碑文）
 * 4. TropicOfCancerMarker（北回歸線標誌：嘉義水上白色漸縮方尖標誌塔＋塔頂三環天球座標儀）
 *
 * 座標慣例：原點在底面中心 (0, 0, 0)，+Y 向上，正面朝 +Z。
 */
import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import type { AssetRenderProps } from '../types.js';
import {
  createPainterlyMaterial,
  getGeoCenterTextTexture,
  getHerringboneBrickTexture,
  getRockMonolithTexture,
  getRoofRibTexture,
  getStoneTexture,
  getStuccoTexture,
  getWindowTexture,
  getWoodPlankTexture,
  getWulingFriezeTexture,
  getWulingPlaqueTexture,
} from './buildingMaterials.js';
import { BeveledBlock, GableRoof, SoftGroundShadow } from './buildingPrimitives.js';

function useDisposeMaterials(mats: Record<string, THREE.Material>) {
  useEffect(
    () => () => {
      Object.values(mats).forEach((m) => m.dispose());
    },
    [mats],
  );
}

// ───────────────────────── 1. 最高小七（清境，海拔約 2050 m） ─────────────────────────

export function HighestConvenienceStore({ seed }: AssetRenderProps) {
  const mats = useMemo(() => {
    const stoneTex = getStoneTexture('#b0b6af', '#858c86', seed);
    const woodTex = getWoodPlankTexture('#c68e5c', '#8c5d36', seed);
    const wallTex = getStuccoTexture('#f6f0e4', '#dfd4bf', seed);
    const roofTex = getRoofRibTexture('#587082', '#3d5160', seed);
    const winTex = getWindowTexture('#8ec4da', '#ffecb8', seed);
    return {
      stone: createPainterlyMaterial('#b0b6af', { map: stoneTex }),
      wood: createPainterlyMaterial('#c68e5c', { map: woodTex }),
      darkWood: createPainterlyMaterial('#8b5e3c'),
      wall: createPainterlyMaterial('#f6f0e4', { map: wallTex }),
      roof: createPainterlyMaterial('#587082', { map: roofTex }),
      fascia: createPainterlyMaterial('#faf8f2'),
      // 以橘、綠、紅三色橫帶暗示山區超商，絕不放任何商標、文字或數字 7
      stripeOrange: createPainterlyMaterial('#ef8132'),
      stripeGreen: createPainterlyMaterial('#2f945e'),
      stripeRed: createPainterlyMaterial('#dc493d'),
      glass: createPainterlyMaterial('#d4edf6', { map: winTex }),
      frame: createPainterlyMaterial('#556773'),
      warmGlow: createPainterlyMaterial('#fff2c8', { emissive: '#ffdf92', emissiveIntensity: 0.42 }),
      metal: createPainterlyMaterial('#cad4da'),
      pine: createPainterlyMaterial('#42824d'),
    };
  }, [seed]);
  useDisposeMaterials(mats);

  return (
    <group>
      <SoftGroundShadow width={11.0} depth={8.4} />

      {/* 山區石砌墊高地基與前側木造休憩露台 */}
      <BeveledBlock size={[9.8, 0.42, 7.2]} position={[0, 0.21, -0.1]} bevel={0.06} material={mats.stone} />
      <BeveledBlock size={[9.6, 0.14, 2.2]} position={[0, 0.48, 2.55]} bevel={0.04} material={mats.wood} />

      {/* 超商主體（石牆裙＋暖米山屋牆身） */}
      <BeveledBlock size={[8.4, 3.25, 5.2]} position={[0, 2.04, -0.85]} bevel={0.1} material={mats.wall} />
      <BeveledBlock size={[8.54, 0.72, 5.34]} position={[0, 0.78, -0.85]} bevel={0.05} material={mats.stone} />

      {/* 山區木屋斜頂（雙坡山牆＋暖木山牆線條＋小煙囪通氣管） */}
      <GableRoof
        width={8.7}
        depth={5.6}
        ridgeHeight={1.82}
        position={[0, 3.66, -0.85]}
        roofMat={mats.roof}
        gableMat={mats.wood}
      />
      <BeveledBlock size={[0.58, 1.05, 0.58]} position={[-2.6, 5.05, -1.85]} bevel={0.04} material={mats.stone} />

      {/* 正面與側邊暖光大片落地櫥窗與自動門 */}
      <mesh position={[0, 1.8, 1.77]} material={mats.glass}>
        <boxGeometry args={[6.9, 2.05, 0.08]} />
      </mesh>
      {[-3.45, -1.05, 1.05, 3.45].map((x, i) => (
        <mesh key={i} position={[x, 1.8, 1.82]} material={mats.frame}>
          <boxGeometry args={[0.1, 2.1, 0.1]} />
        </mesh>
      ))}
      <mesh position={[0, 2.52, 1.65]} material={mats.warmGlow}>
        <boxGeometry args={[6.6, 0.22, 0.08]} />
      </mesh>
      {/* 側面山屋窗 */}
      {([-4.22, 4.22] as const).map((sx, i) => (
        <mesh key={i} position={[sx, 2.0, -0.6]} material={mats.glass}>
          <boxGeometry args={[0.08, 1.6, 2.6]} />
        </mesh>
      ))}

      {/* 前凸超商雨棚與橘、綠、紅三色橫帶（完全無字無商標無數字） */}
      <BeveledBlock size={[8.9, 0.88, 1.85]} position={[0, 3.36, 2.25]} bevel={0.08} material={mats.fascia} />
      {/* 兩根暖木前撐柱 */}
      {([-3.85, 3.85] as const).map((px, i) => (
        <BeveledBlock key={i} size={[0.24, 2.46, 0.24]} position={[px, 1.74, 2.95]} bevel={0.04} material={mats.darkWood} />
      ))}
      {/* 正面三色帶（橘 → 綠 → 紅） */}
      <mesh position={[0, 3.57, 3.19]} material={mats.stripeOrange}>
        <boxGeometry args={[8.82, 0.17, 0.05]} />
      </mesh>
      <mesh position={[0, 3.36, 3.19]} material={mats.stripeGreen}>
        <boxGeometry args={[8.82, 0.17, 0.05]} />
      </mesh>
      <mesh position={[0, 3.15, 3.19]} material={mats.stripeRed}>
        <boxGeometry args={[8.82, 0.17, 0.05]} />
      </mesh>
      {/* 雨棚左右側三色帶延伸 */}
      {([-1, 1] as const).map((side) => (
        <group key={side} position={[side * 4.46, 0, 2.25]}>
          <mesh position={[0, 3.57, 0]} material={mats.stripeOrange}>
            <boxGeometry args={[0.05, 0.17, 1.76]} />
          </mesh>
          <mesh position={[0, 3.36, 0]} material={mats.stripeGreen}>
            <boxGeometry args={[0.05, 0.17, 1.76]} />
          </mesh>
          <mesh position={[0, 3.15, 0]} material={mats.stripeRed}>
            <boxGeometry args={[0.05, 0.17, 1.76]} />
          </mesh>
        </group>
      ))}

      {/* 前露台右側：單車駐車架（車友高山補給意象） */}
      <group position={[2.6, 0.55, 2.65]}>
        <mesh position={[-0.75, 0.52, 0]} material={mats.metal}>
          <cylinderGeometry args={[0.04, 0.04, 1.04, 8]} />
        </mesh>
        <mesh position={[0.75, 0.52, 0]} material={mats.metal}>
          <cylinderGeometry args={[0.04, 0.04, 1.04, 8]} />
        </mesh>
        <mesh position={[0, 1.02, 0]} rotation={[0, 0, Math.PI / 2]} material={mats.metal}>
          <cylinderGeometry args={[0.042, 0.042, 1.56, 8]} />
        </mesh>
      </group>

      {/* 前露台左側：木造打卡立柱（以抽象山峰剪影裝飾，完全無文字與數字）與休憩長椅 */}
      <group position={[-2.95, 0.55, 2.72]}>
        <BeveledBlock size={[1.1, 0.44, 0.42]} position={[0.75, 0.22, -0.25]} bevel={0.04} material={mats.darkWood} />
        <BeveledBlock size={[0.16, 1.85, 0.16]} position={[-0.45, 0.92, 0.18]} bevel={0.03} material={mats.darkWood} />
        <BeveledBlock size={[0.88, 0.68, 0.12]} position={[-0.45, 1.55, 0.22]} bevel={0.04} material={mats.wood} />
        {/* 抽象山峰三角浮雕 */}
        <mesh position={[-0.55, 1.56, 0.3]} material={mats.pine}>
          <coneGeometry args={[0.24, 0.34, 3]} />
        </mesh>
        <mesh position={[-0.32, 1.52, 0.3]} material={mats.stripeGreen}>
          <coneGeometry args={[0.18, 0.26, 3]} />
        </mesh>
      </group>
    </group>
  );
}

// ───────────────────────── 2. 武嶺牌樓（仿實景：粉紅磚色雙柱、紅色筒瓦頂、大理石武嶺面板、磚鋪平台與投幣望遠鏡） ─────────────────────────

export function WulingMonument({ seed }: AssetRenderProps) {
  const mats = useMemo(() => {
    const brickTex = getHerringboneBrickTexture('#c9b2a4', '#b99f90', '#8d7d74', 5, 3);
    const plinthTex = getStoneTexture('#cfd1cc', '#9da19b', seed);
    const plaqueTex = getWulingPlaqueTexture();
    const friezeTex = getWulingFriezeTexture();
    return {
      terrace: createPainterlyMaterial('#c9b2a4', { map: brickTex }),
      plinth: createPainterlyMaterial('#cfd1cc', { map: plinthTex }),
      plinthTop: createPainterlyMaterial('#dde0dc'),
      column: createPainterlyMaterial('#b8716b'),
      columnRing: createPainterlyMaterial('#a05d58'),
      marbleSide: createPainterlyMaterial('#dfe3e4'),
      plaqueFace: createPainterlyMaterial('#ffffff', { map: plaqueTex }),
      friezeFace: createPainterlyMaterial('#ffffff', { map: friezeTex }),
      tileRed: createPainterlyMaterial('#b73c2d'),
      tileBright: createPainterlyMaterial('#cf4f3d'),
      tileDark: createPainterlyMaterial('#8b2b20'),
      eaveGreen: createPainterlyMaterial('#428b52'),
      eaveWhite: createPainterlyMaterial('#eef2ec'),
      eaveAccent: createPainterlyMaterial('#d95240'),
      railWood: createPainterlyMaterial('#8c969d'),
      railDark: createPainterlyMaterial('#6f7980'),
      scopePost: createPainterlyMaterial('#313c43'),
      scopeMetal: createPainterlyMaterial('#c8d0d6'),
      scopeLens: createPainterlyMaterial('#1f2830'),
    };
  }, [seed]);
  useDisposeMaterials(mats);

  // 11 根凸出圓筒瓦（中央段較高、左右兩翼階梯略降）
  const centerTiles = [-1.04, -0.52, 0, 0.52, 1.04];
  const wingTiles = [-2.48, -2.02, -1.56, 1.56, 2.02, 2.48];

  return (
    <group>
      <SoftGroundShadow width={9.4} depth={5.8} />

      {/* 人字形磚鋪觀景平台 */}
      <BeveledBlock size={[8.8, 0.22, 5.2]} position={[0, 0.11, 0]} bevel={0.04} material={mats.terrace} />

      {/* 灰白長方形石座（底座＋上緣收邊） */}
      <group position={[-0.35, 0.22, 0.25]} scale={[1.12, 1, 1]}>
        <BeveledBlock size={[3.55, 0.68, 1.38]} position={[0, 0.34, 0]} bevel={0.06} material={mats.plinth} />
        <BeveledBlock size={[3.68, 0.14, 1.48]} position={[0, 0.72, 0]} bevel={0.04} material={mats.plinthTop} />

        {/* 兩根粉紅磚色圓柱 */}
        {([-1.28, 1.28] as const).map((px, i) => (
          <group key={i} position={[px, 0.78, 0]}>
            <mesh position={[0, 0.08, 0]} material={mats.columnRing}>
              <cylinderGeometry args={[0.30, 0.33, 0.16, 12]} />
            </mesh>
            <mesh position={[0, 1.58, 0]} material={mats.column}>
              <cylinderGeometry args={[0.25, 0.27, 3.05, 12]} />
            </mesh>
            <mesh position={[0, 3.06, 0]} material={mats.columnRing}>
              <cylinderGeometry args={[0.31, 0.27, 0.16, 12]} />
            </mesh>
          </group>
        ))}

        {/* 柱間大理石白面板（正反面皆為正向不鏡像「武嶺／標高3275公尺」） */}
        <BeveledBlock size={[2.22, 1.48, 0.24]} position={[0, 2.32, 0]} bevel={0.03} material={mats.marbleSide} />
        <mesh position={[0, 2.32, 0.13]} material={mats.plaqueFace}>
          <planeGeometry args={[2.18, 1.42]} />
        </mesh>
        <mesh position={[0, 2.32, -0.13]} rotation={[0, Math.PI, 0]} material={mats.plaqueFace}>
          <planeGeometry args={[2.18, 1.42]} />
        </mesh>

        {/* 上下藍、黃、紅、綠菱形彩繪飾帶 */}
        {[3.22, 1.42].map((fy, fi) => (
          <group key={fi} position={[0, fy, 0]}>
            <BeveledBlock size={[2.24, 0.32, 0.28]} bevel={0.02} material={mats.tileDark} />
            <mesh position={[0, 0, 0.15]} material={mats.friezeFace}>
              <planeGeometry args={[2.2, 0.3]} />
            </mesh>
            <mesh position={[0, 0, -0.15]} rotation={[0, Math.PI, 0]} material={mats.friezeFace}>
              <planeGeometry args={[2.2, 0.3]} />
            </mesh>
          </group>
        ))}

        {/* 屋簷下橫樑與兩側綠白彩繪木雕斜撐 */}
        <BeveledBlock size={[4.85, 0.24, 0.44]} position={[0, 3.82, 0]} bevel={0.04} material={mats.columnRing} />
        {([-1, 1] as const).map((side) => (
          <group key={side} position={[side * 1.88, 3.44, 0]}>
            {/* 綠色上底與白色雲紋雕刻斜撐 */}
            <mesh position={[0, 0.12, 0]} rotation={[0, 0, side * 0.36]} material={mats.eaveGreen}>
              <boxGeometry args={[1.18, 0.24, 0.36]} />
            </mesh>
            <mesh position={[-side * 0.12, -0.02, 0.02]} rotation={[0, 0, side * 0.42]} material={mats.eaveWhite}>
              <boxGeometry args={[0.92, 0.22, 0.38]} />
            </mesh>
            <mesh position={[side * 0.16, 0.06, 0.21]} material={mats.eaveAccent}>
              <sphereGeometry args={[0.11, 8, 7]} />
            </mesh>
          </group>
        ))}

        {/* 紅色筒瓦雙坡屋頂：中央主頂較高、左右翼略降 */}
        {/* 中央高脊屋頂 */}
        <group position={[0, 4.18, 0]}>
          {/* 前後斜屋面底板 */}
          <mesh position={[0, 0.02, 0.44]} rotation={[0.46, 0, 0]} material={mats.tileDark}>
            <boxGeometry args={[2.76, 0.14, 1.18]} />
          </mesh>
          <mesh position={[0, 0.02, -0.44]} rotation={[-0.46, 0, 0]} material={mats.tileDark}>
            <boxGeometry args={[2.76, 0.14, 1.18]} />
          </mesh>
          {/* 中央屋脊 */}
          <BeveledBlock size={[2.78, 0.26, 0.32]} position={[0, 0.32, 0]} bevel={0.04} material={mats.tileRed} />
          {/* 一根根凸出的紅色圓筒瓦＋瓦當端頭（前後兩坡） */}
          {centerTiles.map((tx, ti) => (
            <group key={ti} position={[tx, 0, 0]}>
              <mesh position={[0, 0.08, 0.48]} rotation={[Math.PI / 2 + 0.46, 0, 0]} material={ti % 2 === 0 ? mats.tileBright : mats.tileRed}>
                <cylinderGeometry args={[0.105, 0.115, 1.24, 8]} />
              </mesh>
              <mesh position={[0, -0.17, 1.02]} rotation={[Math.PI / 2 + 0.46, 0, 0]} material={mats.tileDark}>
                <cylinderGeometry args={[0.12, 0.12, 0.08, 8]} />
              </mesh>
              <mesh position={[0, 0.08, -0.48]} rotation={[Math.PI / 2 - 0.46, 0, 0]} material={ti % 2 === 0 ? mats.tileBright : mats.tileRed}>
                <cylinderGeometry args={[0.105, 0.115, 1.24, 8]} />
              </mesh>
              <mesh position={[0, -0.17, -1.02]} rotation={[Math.PI / 2 - 0.46, 0, 0]} material={mats.tileDark}>
                <cylinderGeometry args={[0.12, 0.12, 0.08, 8]} />
              </mesh>
            </group>
          ))}
        </group>

        {/* 左右略低側翼屋頂與凸出筒瓦 */}
        {([-1, 1] as const).map((side) => (
          <group key={side} position={[side * 1.98, 3.96, 0]}>
            <mesh position={[0, 0.02, 0.40]} rotation={[0.44, 0, 0]} material={mats.tileDark}>
              <boxGeometry args={[1.42, 0.14, 1.08]} />
            </mesh>
            <mesh position={[0, 0.02, -0.40]} rotation={[-0.44, 0, 0]} material={mats.tileDark}>
              <boxGeometry args={[1.42, 0.14, 1.08]} />
            </mesh>
            <BeveledBlock size={[1.46, 0.22, 0.28]} position={[0, 0.28, 0]} bevel={0.04} material={mats.tileRed} />
          </group>
        ))}
        {wingTiles.map((tx, ti) => (
          <group key={ti} position={[tx, 3.96, 0]}>
            <mesh position={[0, 0.07, 0.44]} rotation={[Math.PI / 2 + 0.44, 0, 0]} material={mats.tileBright}>
              <cylinderGeometry args={[0.10, 0.11, 1.12, 8]} />
            </mesh>
            <mesh position={[0, -0.15, 0.94]} rotation={[Math.PI / 2 + 0.44, 0, 0]} material={mats.tileDark}>
              <cylinderGeometry args={[0.115, 0.115, 0.08, 8]} />
            </mesh>
            <mesh position={[0, 0.07, -0.44]} rotation={[Math.PI / 2 - 0.44, 0, 0]} material={mats.tileBright}>
              <cylinderGeometry args={[0.10, 0.11, 1.12, 8]} />
            </mesh>
            <mesh position={[0, -0.15, -0.94]} rotation={[Math.PI / 2 - 0.44, 0, 0]} material={mats.tileDark}>
              <cylinderGeometry args={[0.115, 0.115, 0.08, 8]} />
            </mesh>
          </group>
        ))}
      </group>

      {/* 後側灰色木欄杆（呼應武嶺觀景平台背景欄杆） */}
      <group position={[0, 0.22, -2.28]}>
        <mesh position={[0, 0.94, 0]} material={mats.railWood}>
          <boxGeometry args={[8.5, 0.11, 0.12]} />
        </mesh>
        <mesh position={[0, 0.54, 0]} material={mats.railWood}>
          <boxGeometry args={[8.5, 0.08, 0.09]} />
        </mesh>
        {[-4.1, -2.75, -1.38, 0, 1.38, 2.75, 4.1].map((rx, i) => (
          <mesh key={i} position={[rx, 0.54, 0]} material={mats.railDark}>
            <boxGeometry args={[0.12, 1.06, 0.12]} />
          </mesh>
        ))}
      </group>

      {/* 右側投幣式景觀望遠鏡（直立黑灰基柱＋雙筒金屬望遠鏡頭） */}
      <group position={[3.22, 0.22, -0.35]}>
        <mesh position={[0, 0.06, 0]} material={mats.scopePost}>
          <cylinderGeometry args={[0.24, 0.28, 0.12, 10]} />
        </mesh>
        <mesh position={[0, 0.82, 0]} material={mats.scopePost}>
          <boxGeometry args={[0.20, 1.48, 0.22]} />
        </mesh>
        {/* 投幣機盒與轉軸 */}
        <mesh position={[0, 1.18, 0.12]} material={mats.scopeMetal}>
          <boxGeometry args={[0.16, 0.28, 0.06]} />
        </mesh>
        <mesh position={[0, 1.62, 0]} material={mats.scopeMetal}>
          <cylinderGeometry args={[0.07, 0.09, 0.20, 8]} />
        </mesh>
        {/* 雙筒望遠鏡本體（朝向遠山與觀景方向） */}
        <group position={[0, 1.78, 0]} rotation={[0.08, 0.18, 0]}>
          <BeveledBlock size={[0.56, 0.26, 0.44]} bevel={0.05} material={mats.scopeMetal} />
          <mesh position={[-0.14, 0, 0.24]} rotation={[Math.PI / 2, 0, 0]} material={mats.scopeLens}>
            <cylinderGeometry args={[0.09, 0.09, 0.14, 10]} />
          </mesh>
          <mesh position={[0.14, 0, 0.24]} rotation={[Math.PI / 2, 0, 0]} material={mats.scopeLens}>
            <cylinderGeometry args={[0.09, 0.09, 0.14, 10]} />
          </mesh>
          {/* 保護外框 */}
          <mesh position={[0, 0.15, 0]} material={mats.scopePost}>
            <boxGeometry args={[0.60, 0.05, 0.34]} />
          </mesh>
        </group>
      </group>
    </group>
  );
}

// ───────────────────────── 3. 台灣地理中心碑（仿實景：直立尖頂大灰岩＋金色直書「台灣地理中心」＋左右圓石＋紅磚鋪面） ─────────────────────────

/** 建立直立、頂端偏尖的天然巨石主體幾何（仿 geographic-center.jpg 輪廓） */
function createGeoCenterBoulderGeometry(): THREE.ExtrudeGeometry {
  const s = new THREE.Shape();
  s.moveTo(-0.96, 0);
  s.lineTo(0.88, 0);
  s.quadraticCurveTo(1.18, 1.35, 1.05, 2.75);
  s.lineTo(0.91, 3.76);
  s.lineTo(0.55, 4.38);
  s.lineTo(-0.22, 3.96);
  s.quadraticCurveTo(-0.88, 3.55, -1.16, 2.55);
  s.quadraticCurveTo(-1.28, 1.25, -0.96, 0);
  s.closePath();

  const geom = new THREE.ExtrudeGeometry(s, {
    depth: 1.02,
    bevelEnabled: true,
    bevelSegments: 3,
    bevelSize: 0.22,
    bevelThickness: 0.24,
    curveSegments: 12,
  });
  geom.translate(0, 0, -0.51);
  // ExtrudeGeometry 的預設 UV 是公尺座標，超出 0..1 會把岩紋拉成純色。
  const { position, uv } = geom.attributes;
  for (let i = 0; i < position!.count; i++) {
    uv!.setXY(i, (position!.getX(i) + 1.5) / 3, (position!.getY(i) + 0.25) / 5);
  }
  geom.computeVertexNormals();
  return geom;
}

export function GeographicCenterMonument({ seed }: AssetRenderProps) {
  const monolithGeom = useMemo(() => createGeoCenterBoulderGeometry(), []);
  useEffect(() => () => monolithGeom.dispose(), [monolithGeom]);

  const mats = useMemo(() => {
    const brickTex = getHerringboneBrickTexture('#b95c48', '#a44d3b', '#7b4b3f', 4, 3);
    const rockTex = getRockMonolithTexture(seed);
    const textTex = getGeoCenterTextTexture();
    return {
      plaza: createPainterlyMaterial('#b95c48', { map: brickTex }),
      monolith: createPainterlyMaterial('#e8e5e0', { map: rockTex }),
      leftBoulder: createPainterlyMaterial('#767871'),
      rightBoulder: createPainterlyMaterial('#9d9684'),
      textOverlay: new THREE.MeshBasicMaterial({
        map: textTex,
        transparent: true,
        depthWrite: false,
      }),
      whiteRail: createPainterlyMaterial('#efeee8'),
      railTrim: createPainterlyMaterial('#cfd4d6'),
      trunk: createPainterlyMaterial('#694b36'),
      leafA: createPainterlyMaterial('#4b8f42'),
      leafB: createPainterlyMaterial('#63a948'),
      leafC: createPainterlyMaterial('#3c7b3a'),
    };
  }, [seed]);
  useDisposeMaterials(mats);

  return (
    <group>
      <SoftGroundShadow width={6.8} depth={5.2} />

      {/* 紅磚鋪面廣場 */}
      <BeveledBlock size={[6.4, 0.18, 4.6]} position={[0, 0.09, 0.1]} bevel={0.04} material={mats.plaza} />

      {/* 中央主角：直立尖頂大灰岩（高約 4.5 m）＋正面金色直書「台灣地理中心」（正向無鏡像） */}
      <group position={[0, 0.16, 0.25]}>
        <mesh geometry={monolithGeom} material={mats.monolith} />
        {/* 金色直書貼於岩面正前方（+Z，無小字落款） */}
        <mesh position={[-0.08, 2.35, 0.77]} material={mats.textOverlay}>
          <planeGeometry args={[1.05, 2.65]} />
        </mesh>
      </group>

      {/* 左側較矮的深灰圓石 */}
      <mesh position={[-1.68, 0.82, 0.35]} scale={[1.18, 0.82, 0.94]} rotation={[0.08, 0.3, -0.08]} material={mats.leftBoulder}>
        <dodecahedronGeometry args={[0.88, 1]} />
      </mesh>

      {/* 右側較矮的暖灰圓石 */}
      <mesh position={[1.76, 0.92, 0.42]} scale={[1.15, 0.95, 0.98]} rotation={[-0.05, -0.25, 0.06]} material={mats.rightBoulder}>
        <dodecahedronGeometry args={[0.96, 1]} />
      </mesh>

      {/* 兩側與後方白色矮欄杆 */}
      <group position={[0, 0.18, -1.15]}>
        {/* 左段白欄 */}
        <BeveledBlock size={[1.85, 0.56, 0.22]} position={[-2.15, 0.28, 0.4]} bevel={0.03} material={mats.whiteRail} />
        <mesh position={[-2.15, 0.82, 0.4]} material={mats.railTrim}>
          <boxGeometry args={[1.85, 0.07, 0.07]} />
        </mesh>
        {/* 右段白欄 */}
        <BeveledBlock size={[1.85, 0.56, 0.22]} position={[2.15, 0.28, 0.4]} bevel={0.03} material={mats.whiteRail} />
        <mesh position={[2.15, 0.82, 0.4]} material={mats.railTrim}>
          <boxGeometry args={[1.85, 0.07, 0.07]} />
        </mesh>
        {[-2.95, -1.35, 1.35, 2.95].map((rx, i) => (
          <mesh key={i} position={[rx, 0.64, 0.4]} material={mats.whiteRail}>
            <boxGeometry args={[0.1, 0.68, 0.1]} />
          </mesh>
        ))}
      </group>

      {/* 後方低多邊形綠樹與灌木（呼應實景後方濃密綠蔭） */}
      {([
        [-2.05, -1.45, 1.05],
        [1.95, -1.52, 0.96],
      ] as const).map(([tx, tz, sc], i) => (
        <group key={i} position={[tx, 0.18, tz]} scale={sc}>
          <mesh position={[0, 1.55, 0]} material={mats.trunk}>
            <cylinderGeometry args={[0.14, 0.22, 3.1, 7]} />
          </mesh>
          <mesh position={[0, 3.45, 0]} scale={[1.15, 0.88, 1.1]} material={i === 0 ? mats.leafA : mats.leafB}>
            <sphereGeometry args={[1.25, 10, 8]} />
          </mesh>
          <mesh position={[0.72, 3.15, 0.35]} material={mats.leafB}>
            <sphereGeometry args={[0.88, 9, 7]} />
          </mesh>
          <mesh position={[-0.68, 3.05, -0.28]} material={mats.leafC}>
            <sphereGeometry args={[0.86, 9, 7]} />
          </mesh>
        </group>
      ))}
      {/* 後方矮綠籬灌木 */}
      {[-1.2, 0.95, 2.45].map((bx, i) => (
        <mesh key={i} position={[bx, 0.56, -1.35]} scale={[1.25, 0.78, 1.05]} material={i % 2 === 0 ? mats.leafB : mats.leafA}>
          <sphereGeometry args={[0.58, 9, 7]} />
        </mesh>
      ))}
    </group>
  );
}

// ───────────────────────── 4. 北回歸線標誌（嘉義水上白色塔） ─────────────────────────

export function TropicOfCancerMarker({ seed }: AssetRenderProps) {
  const mats = useMemo(() => {
    const whiteTex = getStuccoTexture('#f8f7f2', '#dce1e5', seed);
    const stoneTex = getStoneTexture('#cbc5b9', '#9f988c', seed);
    return {
      baseStone: createPainterlyMaterial('#d0cac0', { map: stoneTex }),
      terracotta: createPainterlyMaterial('#c56e54'),
      whiteTower: createPainterlyMaterial('#faf9f4', { map: whiteTex }),
      whiteRib: createPainterlyMaterial('#ecebe4'),
      plaque: createPainterlyMaterial('#59738c'),
      gold: createPainterlyMaterial('#eab84b'),
      metal: createPainterlyMaterial('#cfdbe2'),
      shrub: createPainterlyMaterial('#55934c'),
    };
  }, [seed]);
  useDisposeMaterials(mats);

  return (
    <group>
      <SoftGroundShadow width={5.6} depth={5.6} />

      {/* 多層階梯圓形白色與陶色廣場基座 */}
      <mesh position={[0, 0.15, 0]} material={mats.baseStone}>
        <cylinderGeometry args={[2.45, 2.6, 0.3, 18]} />
      </mesh>
      <mesh position={[0, 0.39, 0]} material={mats.terracotta}>
        <cylinderGeometry args={[2.0, 2.12, 0.2, 18]} />
      </mesh>
      <mesh position={[0, 0.62, 0]} material={mats.whiteTower}>
        <cylinderGeometry args={[1.55, 1.72, 0.28, 12]} />
      </mesh>
      {/* 正面階梯 */}
      {[0, 1].map((i) => (
        <BeveledBlock
          key={i}
          size={[1.3, 0.18, 0.42]}
          position={[0, 0.09 + i * 0.2, 2.38 - i * 0.36]}
          bevel={0.03}
          material={mats.baseStone}
        />
      ))}

      {/* 漸縮底座墩台 */}
      <mesh position={[0, 1.5, 0]} rotation={[0, Math.PI / 6, 0]} material={mats.whiteTower}>
        <cylinderGeometry args={[0.92, 1.28, 1.52, 6]} />
      </mesh>

      {/* 嘉義水上經典第五代高瘦漸縮白色方尖塔身（3 面主稜＋柔角細槽翼肋） */}
      <mesh position={[0, 5.75, 0]} rotation={[0, Math.PI / 6, 0]} material={mats.whiteTower}>
        <cylinderGeometry args={[0.38, 0.88, 7.1, 6]} />
      </mesh>
      {/* 三道垂直立體翼肋（錯開正面 +Z 飾牌，強化白色高塔立體剪影與光影層次） */}
      {[Math.PI / 3, Math.PI, (5 * Math.PI) / 3].map((ang, i) => (
        <group key={i} rotation={[0, ang, 0]}>
          <mesh position={[0, 5.5, 0.66]} rotation={[-0.065, 0, 0]} material={mats.whiteRib}>
            <boxGeometry args={[0.24, 6.95, 0.28]} />
          </mesh>
        </group>
      ))}

      {/* 塔身幾何色環裝飾與正面無字藍灰飾牌 */}
      <mesh position={[0, 2.32, 0]} rotation={[0, Math.PI / 6, 0]} material={mats.terracotta}>
        <cylinderGeometry args={[0.93, 0.96, 0.2, 6]} />
      </mesh>
      <mesh position={[0, 8.95, 0]} rotation={[0, Math.PI / 6, 0]} material={mats.gold}>
        <cylinderGeometry args={[0.45, 0.48, 0.2, 6]} />
      </mesh>
      <BeveledBlock size={[0.38, 1.9, 0.1]} position={[0, 4.15, 0.82]} bevel={0.02} material={mats.plaque} />

      {/* 塔頂三環交錯天球座標儀＋中心暖金太陽球（高至約 11.4m） */}
      <mesh position={[0, 9.65, 0]} material={mats.metal}>
        <cylinderGeometry args={[0.07, 0.12, 0.85, 10]} />
      </mesh>
      <group position={[0, 10.42, 0]}>
        {/* 赤道環（傾斜約 23.5 度，呼應北回歸線！） */}
        <mesh rotation={[Math.PI / 2 - 0.41, 0, 0]} material={mats.metal}>
          <torusGeometry args={[0.95, 0.06, 10, 32]} />
        </mesh>
        {/* 子午環 1 */}
        <mesh rotation={[0, 0.4, 0]} material={mats.metal}>
          <torusGeometry args={[0.95, 0.06, 10, 32]} />
        </mesh>
        {/* 子午環 2 */}
        <mesh rotation={[0, -1.15, 0]} material={mats.metal}>
          <torusGeometry args={[0.95, 0.06, 10, 32]} />
        </mesh>
        {/* 中心太陽金球 */}
        <mesh material={mats.gold}>
          <sphereGeometry args={[0.22, 12, 12]} />
        </mesh>
      </group>

      {/* 基座四週點綴低矮植栽 */}
      {[0.65, 2.45, 3.85, 5.55].map((ang, i) => (
        <mesh
          key={i}
          position={[Math.cos(ang) * 2.05, 0.45, Math.sin(ang) * 2.05]}
          scale={[1.1, 0.72, 1.1]}
          material={mats.shrub}
        >
          <sphereGeometry args={[0.3, 8, 7]} />
        </mesh>
      ))}
    </group>
  );
}
