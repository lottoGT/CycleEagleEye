/**
 * 角色身邊的道具：沙發、辦公桌椅、桌機螢幕、鍵盤、文件、筆電、滑鼠、手機、公路車。
 * 全部 three.js 基本幾何。世界座標：地板 y = 0，坐著的角色髖部在 `SEAT_HIP_Y`。
 */
import * as THREE from 'three';
import type { ChibiRiderPose } from './motion.js';
import { useCharacterDetail } from './detail.js';
import { CHIBI_BIKE_RIG } from './motion.js';
import { BIKE_COLORS, PROP_COLORS } from './palette.js';
import { Box, smoothMat, Seg, type V3 } from './parts.js';

export const SEAT_HIP_Y = 0.36;
export const DESK_TOP_Y = 0.6;

/** 螢幕面：有貼圖就貼（觀戰室錄影），沒有就顯示深色 */
export function ScreenFace({ w, h, texture, glow = 1 }: { w: number; h: number; texture?: THREE.Texture | null; glow?: number }) {
  return (
    <mesh>
      <planeGeometry args={[w, h]} />
      {texture ? (
        <meshBasicMaterial map={texture} toneMapped={false} color={new THREE.Color(glow, glow, glow)} />
      ) : (
        <meshBasicMaterial color={PROP_COLORS.screenOff} />
      )}
    </mesh>
  );
}

// ───────────── 阿嬤：沙發、手機 ─────────────

export function Sofa() {
  const c = PROP_COLORS.sofa;
  return (
    <group>
      <Box pos={[0, 0.14, 0.05]} size={[1.3, 0.22, 0.75]} color={c} />
      <Box pos={[0, 0.29, 0.1]} size={[1.1, 0.1, 0.62]} color={PROP_COLORS.sofaCushion} />
      <Box pos={[0, 0.55, -0.27]} size={[1.3, 0.62, 0.2]} color={c} />
      <Box pos={[0, 0.6, -0.15]} size={[1.05, 0.45, 0.08]} color={PROP_COLORS.sofaCushion} rot={[-0.12, 0, 0]} />
      {[-1, 1].map((s) => (
        <Box key={s} pos={[s * 0.6, 0.36, 0.05]} size={[0.16, 0.3, 0.74]} color={c} />
      ))}
      {[-1, 1].map((s) =>
        [-1, 1].map((t) => <Box key={`${s}${t}`} pos={[s * 0.56, 0.02, 0.05 + t * 0.3]} size={[0.06, 0.05, 0.06]} color={PROP_COLORS.woodDark} />),
      )}
    </group>
  );
}

/** 手機（螢幕朝 +z）；`texture` 是手機版觀戰室畫面 */
export function Phone({ texture }: { texture?: THREE.Texture | null }) {
  return (
    <group>
      <Box pos={[0, 0, -0.006]} size={[0.105, 0.2, 0.014]} color={PROP_COLORS.phone} roughness={0.4} />
      <group position={[0, 0, 0.0015]}>
        <ScreenFace w={0.092} h={0.184} texture={texture} />
      </group>
    </group>
  );
}

// ───────────── 阿傑：辦公桌、椅子、螢幕 ─────────────

export function OfficeChair() {
  const c = PROP_COLORS.chair;
  return (
    <group>
      <Box pos={[0, SEAT_HIP_Y - 0.11, 0.08]} size={[0.5, 0.07, 0.46]} color={c} />
      <Box pos={[0, SEAT_HIP_Y + 0.2, -0.2]} size={[0.46, 0.5, 0.07]} color={c} rot={[-0.08, 0, 0]} />
      <Seg from={[0, 0.05, 0.05]} to={[0, SEAT_HIP_Y - 0.12, 0.05]} r={0.03} color="#8a8f99" />
      {[0, 1, 2, 3, 4].map((i) => {
        const a = (i / 5) * Math.PI * 2;
        return <Seg key={i} from={[0, 0.05, 0.05]} to={[Math.cos(a) * 0.26, 0.03, 0.05 + Math.sin(a) * 0.26]} r={0.022} color="#8a8f99" />;
      })}
    </group>
  );
}

/** 桌子：桌面前緣在 z = front，往 -z 延伸 depth */
export function Desk({ width = 1.5, depth = 0.75, front = -0.28, color = PROP_COLORS.desk }: { width?: number; depth?: number; front?: number; color?: string }) {
  const zc = front - depth / 2;
  return (
    <group>
      <Box pos={[0, DESK_TOP_Y - 0.025, zc]} size={[width, 0.05, depth]} color={color} />
      {[-1, 1].map((s) =>
        [-1, 1].map((t) => (
          <Box key={`${s}${t}`} pos={[s * (width / 2 - 0.06), (DESK_TOP_Y - 0.05) / 2, zc + t * (depth / 2 - 0.06)]} size={[0.05, DESK_TOP_Y - 0.05, 0.05]} color={PROP_COLORS.woodDark} />
        )),
      )}
    </group>
  );
}

/** 桌機螢幕：顯示區中心在 `center`、面向 +z */
export function Monitor({ center, width, height, texture, glow }: { center: V3; width: number; height: number; texture?: THREE.Texture | null; glow?: number }) {
  const [cx, cy, cz] = center;
  const bezel = 0.025;
  return (
    <group>
      <Box pos={[cx, cy, cz - 0.022]} size={[width + bezel * 2, height + bezel * 2, 0.035]} color={PROP_COLORS.monitor} roughness={0.5} />
      <Box pos={[cx, cy - height / 2 - 0.03, cz - 0.03]} size={[0.16, 0.06, 0.025]} color={PROP_COLORS.monitor} />
      <Box pos={[cx, (DESK_TOP_Y + cy - height / 2) / 2, cz - 0.07]} size={[0.06, cy - height / 2 - DESK_TOP_Y, 0.04]} color="#5b616b" />
      <Box pos={[cx, DESK_TOP_Y + 0.01, cz - 0.04]} size={[0.28, 0.02, 0.2]} color="#5b616b" />
      <group position={[cx, cy, cz - 0.003]}>
        <ScreenFace w={width} h={height} texture={texture} glow={glow} />
      </group>
    </group>
  );
}

export function Keyboard({ pos }: { pos: V3 }) {
  return (
    <group position={pos}>
      <Box pos={[0, 0.012, 0]} size={[0.42, 0.024, 0.14]} color="#e8eaee" />
      {[0, 1, 2].map((r) => (
        <Box key={r} pos={[0, 0.026, -0.04 + r * 0.04]} size={[0.38, 0.006, 0.026]} color="#c3c8d0" />
      ))}
    </group>
  );
}

export function Papers({ pos, rot = 0 }: { pos: V3; rot?: number }) {
  return (
    <group position={pos} rotation={[0, rot, 0]}>
      <Box pos={[0, 0.004, 0]} size={[0.21, 0.008, 0.29]} color={PROP_COLORS.paper} />
      <Box pos={[0.02, 0.011, -0.01]} size={[0.21, 0.006, 0.29]} color="#fff7e0" rot={[0, 0.15, 0]} />
      {[0, 1, 2, 3].map((i) => (
        <Box key={i} pos={[0.02, 0.0145, -0.08 + i * 0.045]} size={[0.14, 0.002, 0.012]} color="#9fb0c8" rot={[0, 0.15, 0]} />
      ))}
    </group>
  );
}

export function Mug({ pos }: { pos: V3 }) {
  const detail = useCharacterDetail();
  return (
    <group position={pos}>
      <mesh position={[0, 0.05, 0]} material={smoothMat(PROP_COLORS.mug)}>
        <cylinderGeometry args={[0.04, 0.036, 0.1, 24]} />
      </mesh>
      <mesh position={[0.045, 0.05, 0]} rotation={[0, 0, 0]} material={smoothMat(PROP_COLORS.mug)}>
        <torusGeometry args={[0.025, 0.008, ...detail.torus]} />
      </mesh>
    </group>
  );
}

// ───────────── 小騾：Mac 筆電、滑鼠 ─────────────

/** 筆電（鍵盤面中心在原點、螢幕在 -z 邊往上掀開，面向 +z）；不畫任何品牌標誌 */
export function Laptop({ texture, open = 1.85 }: { texture?: THREE.Texture | null; open?: number }) {
  const w = 0.5;
  const d = 0.34;
  const sh = 0.31;
  return (
    <group>
      <Box pos={[0, 0.008, 0]} size={[w, 0.016, d]} color={PROP_COLORS.laptop} roughness={0.35} />
      <Box pos={[0, 0.0175, -0.035]} size={[w * 0.86, 0.003, d * 0.48]} color={PROP_COLORS.laptopDark} />
      <Box pos={[0, 0.0175, 0.11]} size={[0.16, 0.003, 0.09]} color="#b9bfc7" />
      <group position={[0, 0.016, -d / 2]} rotation={[-(open - Math.PI / 2), 0, 0]}>
        <Box pos={[0, sh / 2, -0.006]} size={[w, sh, 0.012]} color={PROP_COLORS.laptop} roughness={0.35} />
        <group position={[0, sh / 2, 0.0005]}>
          <ScreenFace w={w * 0.92} h={sh * 0.88} texture={texture} />
        </group>
      </group>
    </group>
  );
}

export function Mouse({ pos, press }: { pos: V3; press: number }) {
  const detail = useCharacterDetail();
  return (
    <group position={pos}>
      <mesh position={[0, 0.02, 0]} scale={[0.75, 0.42, 1.1]} material={smoothMat('#f4f5f7', { roughness: 0.4 })}>
        <sphereGeometry args={[0.05, ...detail.sphere]} />
      </mesh>
      <Box pos={[0, 0.04 - press * 0.004, 0.025]} size={[0.003, 0.004, 0.04]} color="#c7ccd3" />
    </group>
  );
}

// ───────────── 小光：公路車 ─────────────

const R = CHIBI_BIKE_RIG.wheelRadius;
export const BIKE_POINTS = {
  rearHub: [-0.5, R, 0] as V3,
  frontHub: [0.52, R, 0] as V3,
  bb: [CHIBI_BIKE_RIG.bb.x, CHIBI_BIKE_RIG.bb.y, 0] as V3,
  seatCluster: [-0.13, 0.66, 0] as V3,
  headTop: [0.4, 0.7, 0] as V3,
  headBottom: [0.43, 0.57, 0] as V3,
  saddle: [-0.18, 0.745, 0] as V3,
  barCenter: [0.47, 0.77, 0] as V3,
};

function Wheel({ at, angle }: { at: V3; angle: number }) {
  const detail = useCharacterDetail();
  return (
    <group position={at}>
      <mesh material={smoothMat(BIKE_COLORS.tire, { roughness: 0.9 })}>
        <torusGeometry args={[R - 0.025, 0.028, ...detail.wheel]} />
      </mesh>
      <mesh material={smoothMat(BIKE_COLORS.rim, { roughness: 0.35, metalness: 0.3 })}>
        <torusGeometry args={[R - 0.062, 0.014, ...detail.wheel]} />
      </mesh>
      <group rotation={[0, 0, angle]}>
        {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => (
          <mesh key={i} rotation={[0, 0, (i / 8) * Math.PI]} material={smoothMat('#b9c0c8', { metalness: 0.3 })}>
            <boxGeometry args={[(R - 0.07) * 2, 0.006, 0.006]} />
          </mesh>
        ))}
        {/* 輪框上一小段彩色標記，看得出輪子在轉 */}
        <mesh position={[0, R - 0.062, 0.012]} material={smoothMat(BIKE_COLORS.frame)}>
          <boxGeometry args={[0.06, 0.02, 0.01]} />
        </mesh>
      </group>
      <mesh rotation={[Math.PI / 2, 0, 0]} material={smoothMat('#8d949c')}>
        <cylinderGeometry args={[0.025, 0.025, 0.08, 24]} />
      </mesh>
    </group>
  );
}

/** 公路車（車頭朝 +x，車身在 z = 0 平面；鏡頭在 +z 看到的是車的右側） */
export function RoadBike({ pose }: { pose: ChibiRiderPose }) {
  const detail = useCharacterDetail();
  const P = BIKE_POINTS;
  const f = BIKE_COLORS.frame;
  const tr = 0.022;
  const bb = P.bb;
  const crank = (a: number, side: 1 | -1) => {
    const px = bb[0] + Math.cos(a) * CHIBI_BIKE_RIG.crankLen;
    const py = bb[1] + Math.sin(a) * CHIBI_BIKE_RIG.crankLen;
    const z = side * 0.075;
    return (
      <group key={side}>
        <Seg from={[bb[0], bb[1], z]} to={[px, py, z]} r={0.014} color="#5d646d" />
        <Box pos={[px, py, z + side * 0.035]} size={[0.08, 0.015, 0.06]} color="#2a2a2e" />
      </group>
    );
  };
  return (
    <group>
      <Wheel at={P.rearHub} angle={pose.wheelAngle} />
      <Wheel at={P.frontHub} angle={pose.wheelAngle} />
      <Seg from={bb} to={P.seatCluster} r={tr} color={f} />
      <Seg from={P.seatCluster} to={P.headTop} r={tr} color={f} />
      <Seg from={bb} to={P.headBottom} r={tr * 1.15} color={f} />
      <Seg from={P.headBottom} to={P.headTop} r={tr * 1.2} color={f} />
      {[-1, 1].map((s) => (
        <group key={s}>
          <Seg from={[bb[0], bb[1], s * 0.03]} to={[P.rearHub[0], P.rearHub[1], s * 0.045]} r={0.015} color={f} />
          <Seg from={[P.seatCluster[0], P.seatCluster[1], s * 0.02]} to={[P.rearHub[0], P.rearHub[1], s * 0.045]} r={0.014} color={f} />
          <Seg from={[P.headBottom[0], P.headBottom[1], s * 0.025]} to={[P.frontHub[0], P.frontHub[1], s * 0.045]} r={0.016} color={f} />
        </group>
      ))}
      {/* 坐管、坐墊 */}
      <Seg from={P.seatCluster} to={[P.saddle[0] + 0.01, P.saddle[1] - 0.02, 0]} r={0.016} color="#9aa3ad" />
      <Box pos={P.saddle} size={[0.22, 0.04, 0.09]} color={BIKE_COLORS.saddle} rot={[0, 0, 0.04]} />
      {/* 龍頭、把手（彎把） */}
      <Seg from={P.headTop} to={P.barCenter} r={0.016} color={BIKE_COLORS.bar} />
      <Seg from={[P.barCenter[0], P.barCenter[1], -0.19]} to={[P.barCenter[0], P.barCenter[1], 0.19]} r={0.015} color={BIKE_COLORS.bar} />
      {[-1, 1].map((s) => (
        <group key={`d${s}`}>
          <Seg from={[P.barCenter[0], P.barCenter[1], s * 0.19]} to={[P.barCenter[0] + 0.08, P.barCenter[1] - 0.05, s * 0.19]} r={0.015} color={BIKE_COLORS.bar} />
          <Seg from={[P.barCenter[0] + 0.08, P.barCenter[1] - 0.05, s * 0.19]} to={[P.barCenter[0] + 0.02, P.barCenter[1] - 0.12, s * 0.19]} r={0.015} color={BIKE_COLORS.bar} />
        </group>
      ))}
      {/* 大盤＋曲柄＋踏板 */}
      <mesh position={[bb[0], bb[1], 0.055]} material={smoothMat(BIKE_COLORS.chainring, { metalness: 0.4, roughness: 0.4 })}>
        <torusGeometry args={[0.085, 0.012, ...detail.torus]} />
      </mesh>
      {crank(pose.crankAngle, 1)}
      {crank(pose.crankAngle + Math.PI, -1)}
      {/* 鏈條（簡化成一條細線） */}
      <Seg from={[bb[0], bb[1] + 0.085, 0.055]} to={[P.rearHub[0], P.rearHub[1] + 0.04, 0.055]} r={0.006} color="#6b7178" />
      <Seg from={[bb[0], bb[1] - 0.085, 0.055]} to={[P.rearHub[0], P.rearHub[1] - 0.04, 0.055]} r={0.006} color="#6b7178" />
    </group>
  );
}
