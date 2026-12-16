/**
 * 台灣騎乘路線經典地標素材（4 種，手繪水彩動畫風、無粗黑描邊、絕無任何品牌商標或字樣）：
 * 1. HighestConvenienceStore（最高小七・清境：海拔 ~2050m 山區風格超商，橘綠紅三色帶暗示，絕無商標/文字/數字 7）
 * 2. WulingMonument（武嶺：路邊石碑＋石砌基座木頭觀景平台與階梯）
 * 3. GeographicCenterMonument（台灣地理中心碑：埔里虎頭山下白色雙弧翼半開百合花碑＋赭色碑座＋頂端雙圓環）
 * 4. TropicOfCancerMarker（北回歸線標誌：嘉義水上白色漸縮方尖標誌塔＋塔頂三環天球座標儀）
 *
 * 座標慣例：原點在底面中心 (0, 0, 0)，+Y 向上，正面朝 +Z。
 */
import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import type { AssetRenderProps } from '../types.js';
import {
  createPainterlyMaterial,
  getRoofRibTexture,
  getStoneTexture,
  getStuccoTexture,
  getWindowTexture,
  getWoodPlankTexture,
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

// ───────────────────────── 2. 武嶺（路邊石碑＋木頭觀景平台） ─────────────────────────

export function WulingMonument({ seed }: AssetRenderProps) {
  // 雕塑化天然高山岩石碑體（微梯形＋圓潤斜頂，呈現武嶺石碑剪影）
  const steleGeom = useMemo(() => {
    const s = new THREE.Shape();
    s.moveTo(-0.88, 0);
    s.lineTo(0.88, 0);
    s.lineTo(0.76, 1.85);
    s.quadraticCurveTo(0.72, 2.38, 0.2, 2.48);
    s.quadraticCurveTo(-0.35, 2.55, -0.78, 2.22);
    s.lineTo(-0.88, 0);
    const g = new THREE.ExtrudeGeometry(s, {
      depth: 0.44,
      bevelEnabled: true,
      bevelSegments: 2,
      bevelSize: 0.08,
      bevelThickness: 0.08,
    });
    g.translate(0, 0, -0.22);
    g.computeVertexNormals();
    return g;
  }, []);

  useEffect(() => () => steleGeom.dispose(), [steleGeom]);

  const mats = useMemo(() => {
    const stoneTex = getStoneTexture('#dad7ce', '#a8a59b', seed);
    const darkStoneTex = getStoneTexture('#9ea39d', '#757b75', seed + 7);
    const woodTex = getWoodPlankTexture('#cb9563', '#94643b', seed);
    const railWoodTex = getWoodPlankTexture('#a67247', '#784d2c', seed + 3);
    return {
      stoneWall: createPainterlyMaterial('#9ea39d', { map: darkStoneTex }),
      granite: createPainterlyMaterial('#dad7ce', { map: stoneTex }),
      plaqueAccent: createPainterlyMaterial('#c84c3c'),
      plaqueSub: createPainterlyMaterial('#5a5f5d'),
      woodDeck: createPainterlyMaterial('#cb9563', { map: woodTex }),
      woodRail: createPainterlyMaterial('#a67247', { map: railWoodTex }),
      roof: createPainterlyMaterial('#627782'),
      bushA: createPainterlyMaterial('#4f8a52'),
      bushB: createPainterlyMaterial('#6ea35a'),
      ground: createPainterlyMaterial('#c2c1b7'),
    };
  }, [seed]);
  useDisposeMaterials(mats);

  return (
    <group>
      <SoftGroundShadow width={10.0} depth={6.4} />

      {/* 整體碎石路邊台基 */}
      <BeveledBlock size={[9.2, 0.2, 5.6]} position={[0, 0.1, 0]} bevel={0.05} material={mats.ground} />

      {/* 左側主角：武嶺天然石碑與雙層石砌基座 */}
      <group position={[-2.45, 0.2, 0.65]}>
        <BeveledBlock size={[2.7, 0.34, 1.85]} position={[0, 0.17, 0]} bevel={0.05} material={mats.stoneWall} />
        <BeveledBlock size={[2.15, 0.32, 1.35]} position={[0, 0.5, 0]} bevel={0.05} material={mats.stoneWall} />
        {/* 石碑主體 */}
        <mesh position={[0, 0.66, 0]} geometry={steleGeom} material={mats.granite} />
        {/* 抽象紅赭色碑面橫條與直條（暗示「武嶺」碑文排版，無任何字樣） */}
        <BeveledBlock size={[0.92, 0.28, 0.06]} position={[0, 2.38, 0.3]} bevel={0.02} material={mats.plaqueAccent} />
        <BeveledBlock size={[0.22, 0.92, 0.05]} position={[-0.22, 1.58, 0.3]} bevel={0.02} material={mats.plaqueSub} />
        <BeveledBlock size={[0.18, 0.78, 0.05]} position={[0.18, 1.56, 0.3]} bevel={0.02} material={mats.plaqueSub} />
      </group>

      {/* 右側：停車場旁石基木頭觀景平台（武嶺亭平台意象） */}
      <group position={[1.7, 0.2, -0.35]}>
        {/* 高山擋土石板基座 */}
        <BeveledBlock size={[5.1, 1.45, 4.1]} position={[0, 0.725, -0.15]} bevel={0.07} material={mats.stoneWall} />
        {/* 寬敞木棧板觀景平台甲板 */}
        <BeveledBlock size={[5.4, 0.2, 4.4]} position={[0, 1.54, -0.15]} bevel={0.04} material={mats.woodDeck} />

        {/* 正面左側上台木階梯 */}
        {[0, 1, 2, 3, 4].map((step) => (
          <BeveledBlock
            key={step}
            size={[1.45, 0.28, 0.38]}
            position={[-1.55, 0.14 + step * 0.29, 2.75 - step * 0.26]}
            bevel={0.03}
            material={mats.woodDeck}
          />
        ))}

        {/* 三面與前側右半部木製觀景護欄（立柱＋上下木扶手） */}
        {/* 背後長護欄 */}
        <mesh position={[0, 2.44, -2.2]} material={mats.woodRail}>
          <boxGeometry args={[5.2, 0.1, 0.12]} />
        </mesh>
        <mesh position={[0, 2.02, -2.2]} material={mats.woodRail}>
          <boxGeometry args={[5.2, 0.07, 0.08]} />
        </mesh>
        {[-2.52, -1.26, 0, 1.26, 2.52].map((rx, i) => (
          <mesh key={i} position={[rx, 2.04, -2.2]} material={mats.woodRail}>
            <boxGeometry args={[0.11, 0.92, 0.11]} />
          </mesh>
        ))}

        {/* 右側護欄 */}
        <mesh position={[2.55, 2.44, -0.15]} material={mats.woodRail}>
          <boxGeometry args={[0.12, 0.1, 4.2]} />
        </mesh>
        <mesh position={[2.55, 2.02, -0.15]} material={mats.woodRail}>
          <boxGeometry args={[0.08, 0.07, 4.2]} />
        </mesh>
        {[-1.1, 0.4, 1.9].map((rz, i) => (
          <mesh key={i} position={[2.55, 2.04, rz]} material={mats.woodRail}>
            <boxGeometry args={[0.11, 0.92, 0.11]} />
          </mesh>
        ))}

        {/* 左側護欄 */}
        <mesh position={[-2.55, 2.44, -0.4]} material={mats.woodRail}>
          <boxGeometry args={[0.12, 0.1, 3.7]} />
        </mesh>
        <mesh position={[-2.55, 2.02, -0.4]} material={mats.woodRail}>
          <boxGeometry args={[0.08, 0.07, 3.7]} />
        </mesh>
        {[-1.1, 0.4, 1.4].map((rz, i) => (
          <mesh key={i} position={[-2.55, 2.04, rz]} material={mats.woodRail}>
            <boxGeometry args={[0.11, 0.92, 0.11]} />
          </mesh>
        ))}

        {/* 前側右半護欄（避開階梯入口） */}
        <mesh position={[0.92, 2.44, 1.9]} material={mats.woodRail}>
          <boxGeometry args={[3.35, 0.1, 0.12]} />
        </mesh>
        <mesh position={[0.92, 2.02, 1.9]} material={mats.woodRail}>
          <boxGeometry args={[3.35, 0.07, 0.08]} />
        </mesh>
        {[-0.65, 0.95].map((rx, i) => (
          <mesh key={i} position={[rx, 2.04, 1.9]} material={mats.woodRail}>
            <boxGeometry args={[0.11, 0.92, 0.11]} />
          </mesh>
        ))}

        {/* 觀景台一角簡潔山岳涼亭棚頂（武嶺亭意象，高約 4.2m） */}
        <group position={[1.1, 1.64, -0.7]}>
          {([
            [-1.1, -1.0],
            [1.1, -1.0],
            [-1.1, 1.0],
            [1.1, 1.0],
          ] as const).map(([px, pz], i) => (
            <mesh key={i} position={[px, 1.02, pz]} material={mats.woodRail}>
              <cylinderGeometry args={[0.085, 0.095, 2.05, 8]} />
            </mesh>
          ))}
          <BeveledBlock size={[2.75, 0.16, 2.55]} position={[0, 2.1, 0]} bevel={0.04} material={mats.roof} />
          <mesh position={[0, 2.42, 0]} rotation={[0, Math.PI / 4, 0]} material={mats.roof}>
            <coneGeometry args={[1.95, 0.56, 4]} />
          </mesh>
        </group>

        {/* 平台上木長椅 */}
        <BeveledBlock size={[1.35, 0.36, 0.42]} position={[-1.4, 1.82, -1.45]} bevel={0.04} material={mats.woodRail} />
      </group>

      {/* 周邊點綴高山箭竹與岩塊 */}
      {[
        [-4.05, 0.35, -1.15, 0.42, true],
        [-3.55, 0.28, -1.65, 0.34, false],
        [-1.35, 0.25, -1.7, 0.38, true],
        [4.15, 0.26, 1.75, 0.36, false],
      ].map(([x, y, z, r, alt], i) => (
        <mesh
          key={i}
          position={[x as number, y as number, z as number]}
          scale={[1.2, 0.72, 1.1]}
          material={alt ? mats.bushA : mats.bushB}
        >
          <sphereGeometry args={[r as number, 9, 8]} />
        </mesh>
      ))}
    </group>
  );
}

// ───────────────────────── 3. 台灣地理中心碑（南投埔里虎頭山下） ─────────────────────────

/** 建立單片向外優雅彎展的白色百合花瓣弧形牆幾何（side = -1 左翼 / +1 右翼） */
function createLilyWingGeometry(side: -1 | 1): THREE.ExtrudeGeometry {
  const s = new THREE.Shape();
  // 在 XY 平面繪製單側半開百合花瓣的立面剪影（從底部細腰往中上優雅張開，頂部向內微收尖）
  s.moveTo(side * 0.52, 0);
  s.lineTo(side * 1.15, 0);
  s.bezierCurveTo(side * 1.95, 1.65, side * 2.48, 3.8, side * 2.18, 5.55);
  s.quadraticCurveTo(side * 1.95, 6.22, side * 1.38, 6.38);
  s.bezierCurveTo(side * 1.48, 4.75, side * 1.18, 2.45, side * 0.52, 0);
  s.closePath();

  const geom = new THREE.ExtrudeGeometry(s, {
    depth: 0.42,
    bevelEnabled: true,
    bevelSegments: 2,
    bevelSize: 0.06,
    bevelThickness: 0.06,
    curveSegments: 16,
  });
  geom.translate(0, 0, -0.21);
  geom.computeVertexNormals();
  return geom;
}

export function GeographicCenterMonument({ seed }: AssetRenderProps) {
  const { leftWing, rightWing } = useMemo(
    () => ({
      leftWing: createLilyWingGeometry(-1),
      rightWing: createLilyWingGeometry(1),
    }),
    [],
  );

  useEffect(
    () => () => {
      leftWing.dispose();
      rightWing.dispose();
    },
    [leftWing, rightWing],
  );

  const mats = useMemo(() => {
    const whiteTex = getStuccoTexture('#f7f6f1', '#dfe2e4', seed);
    const stoneTex = getStoneTexture('#c7bfb2', '#9c9283', seed);
    return {
      plaza: createPainterlyMaterial('#cfc7ba', { map: stoneTex }),
      plazaStep: createPainterlyMaterial('#b57c63'),
      whiteWall: createPainterlyMaterial('#faf9f5', { map: whiteTex }),
      ochreTablet: createPainterlyMaterial('#9e4e3a'),
      goldTrim: createPainterlyMaterial('#e5b955'),
      steel: createPainterlyMaterial('#d5dfe5'),
      shrubA: createPainterlyMaterial('#4f8f4b'),
      shrubB: createPainterlyMaterial('#6ea954'),
    };
  }, [seed]);
  useDisposeMaterials(mats);

  return (
    <group>
      <SoftGroundShadow width={6.4} depth={5.0} />

      {/* 三階圓形暖石廣場基座與正面台階 */}
      <mesh position={[0, 0.14, 0]} material={mats.plaza}>
        <cylinderGeometry args={[2.75, 2.9, 0.28, 24]} />
      </mesh>
      <mesh position={[0, 0.4, 0]} material={mats.plazaStep}>
        <cylinderGeometry args={[2.25, 2.38, 0.26, 24]} />
      </mesh>
      <mesh position={[0, 0.64, 0]} material={mats.plaza}>
        <cylinderGeometry args={[1.78, 1.88, 0.22, 24]} />
      </mesh>
      {/* 正面登碑石階 */}
      {[0, 1, 2].map((i) => (
        <BeveledBlock
          key={i}
          size={[1.65, 0.18, 0.45]}
          position={[0, 0.09 + i * 0.22, 2.55 - i * 0.34]}
          bevel={0.03}
          material={mats.plaza}
        />
      ))}

      {/* 兩片向外環抱的白色弧形牆（半開百合花意象，微微前傾環抱） */}
      <group position={[0, 0.72, -0.05]}>
        <mesh rotation={[0, 0.28, 0]} geometry={leftWing} material={mats.whiteWall} />
        <mesh rotation={[0, -0.28, 0]} geometry={rightWing} material={mats.whiteWall} />
      </group>

      {/* 中央赭色屏牌碑座（無字，以柔和金色細條呈現題字位置感） */}
      <group position={[0, 0.72, 0.06]}>
        <BeveledBlock size={[1.45, 0.42, 0.78]} position={[0, 0.21, 0]} bevel={0.05} material={mats.plaza} />
        <BeveledBlock size={[1.18, 3.25, 0.44]} position={[0, 2.02, 0]} bevel={0.06} material={mats.ochreTablet} />
        {/* 正面金色幾何裝飾帶（非文字） */}
        <mesh position={[0, 2.35, 0.23]} material={mats.goldTrim}>
          <boxGeometry args={[0.32, 1.35, 0.03]} />
        </mesh>
        <mesh position={[0, 1.25, 0.23]} material={mats.goldTrim}>
          <boxGeometry args={[0.72, 0.12, 0.03]} />
        </mesh>

        {/* 頂端不鏽鋼直桿與兩個相交圓環 */}
        <mesh position={[0, 5.1, 0]} material={mats.steel}>
          <cylinderGeometry args={[0.055, 0.068, 2.95, 10]} />
        </mesh>
        <group position={[0, 6.55, 0]}>
          <mesh rotation={[0.35, 0.4, 0]} material={mats.steel}>
            <torusGeometry args={[0.72, 0.065, 10, 28]} />
          </mesh>
          <mesh rotation={[-0.35, -0.85, Math.PI / 3]} material={mats.steel}>
            <torusGeometry args={[0.72, 0.065, 10, 28]} />
          </mesh>
          <mesh material={mats.goldTrim}>
            <sphereGeometry args={[0.14, 10, 10]} />
          </mesh>
        </group>
      </group>

      {/* 廣場兩側修剪圓潤的綠籬灌木 */}
      {([-1, 1] as const).map((side) => (
        <group key={side} position={[side * 2.1, 0.28, 1.1]}>
          <mesh position={[0, 0.28, 0]} scale={[1.15, 0.85, 1.0]} material={mats.shrubA}>
            <sphereGeometry args={[0.38, 10, 8]} />
          </mesh>
          <mesh position={[side * 0.22, 0.22, -0.35]} scale={[1.0, 0.8, 1.0]} material={mats.shrubB}>
            <sphereGeometry args={[0.28, 9, 8]} />
          </mesh>
        </group>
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
