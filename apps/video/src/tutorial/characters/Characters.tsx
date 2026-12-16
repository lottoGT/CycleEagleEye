/**
 * V1 的四個固定角色（劇本 v2）：小光（車手）、阿嬤（在家親友）、阿傑（上班親友）、小騾（主辦人）。
 * 每個角色都是「角色＋身邊道具」的一組場景，動作只由 `frame` 決定（Remotion 逐格渲染）。
 * 全部程式建模，無外部模型。
 */
import type * as THREE from 'three';
import { useCharacterDetail } from './detail.js';
import { solveTwoBoneIK, type Vec2 } from '../../toon/pedalIk.js';
import {
  breathe,
  CHIBI_BIKE_RIG,
  chibiRiderPose,
  glancePose,
  lockOnScreen,
  mousePose,
  typingPose,
  type GlancePose,
} from './motion.js';
import { CHARACTER_COLORS, SKIN } from './palette.js';
import { Arm, Ball, Box, smoothMat, HairCap, Head, HEAD_R, SeatedLegs, Seg, ShadowGroup, Torso, type V3 } from './parts.js';
import {
  BIKE_POINTS,
  Desk,
  DESK_TOP_Y,
  Keyboard,
  Laptop,
  Monitor,
  Mouse,
  Mug,
  OfficeChair,
  Papers,
  Phone,
  RoadBike,
  SEAT_HIP_Y,
  Sofa,
} from './props.js';

export interface CharacterProps {
  frame: number;
  fps: number;
}

// ───────────── 小光：騎公路車 ─────────────

/** 上半身前傾角（弧度） */
const RIDER_LEAN = 0.78;
const TORSO_SHOULDER = 0.44;
const HAND_ON_HOODS: Vec2 = { x: BIKE_POINTS.barCenter[0] - 0.02, y: BIKE_POINTS.barCenter[1] + 0.04 };

/** 小光頭部中心在單車座標的位置（S01 推近鏡頭用） */
export function riderHeadLocal(frame: number, fps: number): V3 {
  const pose = chibiRiderPose(frame, fps);
  const hip = { x: CHIBI_BIKE_RIG.hip.x, y: CHIBI_BIKE_RIG.hip.y + pose.torsoBobY };
  const up = { x: Math.sin(RIDER_LEAN), y: Math.cos(RIDER_LEAN) };
  const neck = 0.56;
  return [hip.x + up.x * neck + 0.16, hip.y + up.y * neck + 0.2, 0];
}

function Helmet() {
  const detail = useCharacterDetail();
  const c = CHARACTER_COLORS.xiaoguang;
  return (
    <group>
      <mesh rotation={[-0.3, 0, 0]} material={smoothMat(c.helmet, { roughness: 0.45 })}>
        <sphereGeometry args={[HEAD_R * 1.14, ...detail.sphere, 0, Math.PI * 2, 0, 1.3]} />
      </mesh>
      {/* 通風孔：貼在安全帽表面的三條深色溝 */}
      {[-1, 0, 1].map((i) => (
        <group key={i} rotation={[-0.3, 0, -i * 0.42]}>
          <mesh position={[0, HEAD_R * 1.12, 0]} material={smoothMat(c.helmetVent)}>
            <boxGeometry args={[0.04, 0.02, 0.22]} />
          </mesh>
        </group>
      ))}
      {/* 橘色帽緣呼應車衣 */}
      <group rotation={[-0.3, 0, 0]}>
        <mesh position={[0, HEAD_R * 1.14 * Math.cos(1.3), 0]} rotation={[Math.PI / 2, 0, 0]} material={smoothMat(c.jersey)}>
          <torusGeometry args={[HEAD_R * 1.14 * Math.sin(1.3), 0.018, ...detail.torus]} />
        </mesh>
      </group>
      {/* 下巴扣帶 */}
      {[-1, 1].map((s) => (
        <Seg key={s} from={[s * 0.2, 0.0, 0.05]} to={[s * 0.1, -0.22, 0.12]} r={0.008} color="#3f4a5a" />
      ))}
    </group>
  );
}

export function Xiaoguang({ frame, fps }: CharacterProps) {
  const c = CHARACTER_COLORS.xiaoguang;
  const pose = chibiRiderPose(frame, fps);
  const hip = { x: CHIBI_BIKE_RIG.hip.x, y: CHIBI_BIKE_RIG.hip.y + pose.torsoBobY };
  const up = { x: Math.sin(RIDER_LEAN), y: Math.cos(RIDER_LEAN) };
  const shoulder = { x: hip.x + up.x * TORSO_SHOULDER, y: hip.y + up.y * TORSO_SHOULDER };
  const arm = solveTwoBoneIK(shoulder, HAND_ON_HOODS, 0.19, 0.22, -1);
  const legs = [
    { leg: pose.rightLeg, z: 0.095 },
    { leg: pose.leftLeg, z: -0.095 },
  ];
  return (
    <ShadowGroup>
      <RoadBike pose={pose} />
      {/* 腿：髖 → 膝 → 踏板 */}
      {legs.map(({ leg, z }) => (
        <group key={z}>
          <Seg from={[hip.x, hip.y, z * 0.8]} to={[leg.knee.x, leg.knee.y, z]} r={0.07} color={c.shorts} />
          <Seg from={[leg.knee.x, leg.knee.y, z]} to={[leg.pedal.x, leg.pedal.y + 0.03, z]} r={0.058} color={SKIN} />
          <Ball pos={[leg.pedal.x + 0.03, leg.pedal.y + 0.025, z]} r={0.06} color={c.shoes} scale={[1.5, 0.7, 0.9]} />
        </group>
      ))}
      {/* 上半身：在單車座標前傾，裡面轉成面向 +x 的角色座標 */}
      <group position={[hip.x, hip.y, 0]} rotation={[0, 0, -RIDER_LEAN]}>
        <group rotation={[0, Math.PI / 2, 0]}>
          <Torso color={c.jersey} />
          {/* 車衣側邊白條、號碼布感的胸前白線 */}
          <mesh position={[0, 0.33, 0.165]} material={smoothMat(c.jerseyTrim)}>
            <boxGeometry args={[0.26, 0.03, 0.03]} />
          </mesh>
          <Head pitch={-0.62} eyeShift={0} eyeDown={0.2}>
            <Helmet />
          </Head>
        </group>
      </group>
      {/* 手臂：肩 → 肘 → 握把（兩段 IK） */}
      {[0.17, -0.17].map((z) => (
        <group key={z}>
          <Seg from={[shoulder.x, shoulder.y, z]} to={[arm.knee.x, arm.knee.y, z * 1.05]} r={0.056} color={c.jersey} />
          <Seg from={[arm.knee.x, arm.knee.y, z * 1.05]} to={[HAND_ON_HOODS.x, HAND_ON_HOODS.y, 0.19 * Math.sign(z)]} r={0.048} color={SKIN} />
          <Ball pos={[HAND_ON_HOODS.x + 0.01, HAND_ON_HOODS.y, 0.19 * Math.sign(z)]} r={0.055} color={SKIN} />
        </group>
      ))}
    </ShadowGroup>
  );
}

// ───────────── 阿嬤：坐沙發低頭打字 ─────────────

function GrandmaHair() {
  const detail = useCharacterDetail();
  const c = CHARACTER_COLORS.grandma;
  return (
    <group>
      <HairCap color={c.hair} coverage={1.45} tilt={0.55} scale={1.05} />
      {/* 包頭 */}
      <Ball pos={[0, 0.2, -0.2]} r={0.11} color={c.hair} />
      <Ball pos={[0, 0.17, -0.12]} r={0.05} color="#9a8f86" scale={[1.6, 0.6, 0.6]} />
      {/* 圓眼鏡 */}
      {[-1, 1].map((s) => (
        <mesh key={s} position={[s * 0.095, -0.005, 0.27]} material={smoothMat(c.glasses)}>
          <torusGeometry args={[0.052, 0.008, ...detail.torus]} />
        </mesh>
      ))}
      <Seg from={[-0.045, 0.0, 0.275]} to={[0.045, 0.0, 0.275]} r={0.006} color={c.glasses} />
    </group>
  );
}

export function Grandma({ frame, fps, phoneTexture }: CharacterProps & { phoneTexture?: THREE.Texture | null }) {
  const c = CHARACTER_COLORS.grandma;
  const t = typingPose(frame, fps);
  const b = breathe(frame, fps);
  return (
    <ShadowGroup>
      <Sofa />
      <group position={[0, SEAT_HIP_Y + 0.02 + b, 0.02]}>
        <SeatedLegs pants={c.pants} shoes={c.shoes} kneeSpread={0.08} />
        <Torso color={c.top} collar="#ffffff" />
        <Head pitch={t.headPitch} eyeDown={-0.9} smile>
          <GrandmaHair />
        </Head>
        {/* 雙手捧手機，拇指輪流點 */}
        <Arm side={1} pose={{ pitch: 0.42, spread: -0.42, bend: 1.32 }} sleeve={c.top} />
        <Arm side={-1} pose={{ pitch: 0.42, spread: -0.42, bend: 1.32 }} sleeve={c.top} />
        <group position={[0, 0.3, 0.33]} rotation={[-0.95, 0, 0]}>
          <Phone texture={phoneTexture} />
          <Ball pos={[0.03, -0.035, 0.02 - t.leftThumb * 0.012]} r={0.02} color={SKIN} />
          <Ball pos={[-0.03, -0.035, 0.02 - t.rightThumb * 0.012]} r={0.02} color={SKIN} />
        </group>
      </group>
    </ShadowGroup>
  );
}

// ───────────── 阿傑：辦公桌偷瞄螢幕 ─────────────

function AJieHair() {
  const c = CHARACTER_COLORS.ajie;
  return (
    <group>
      <HairCap color={c.hair} coverage={1.2} tilt={0.35} scale={1.05} />
      {/* 瀏海 */}
      <mesh position={[0.05, 0.19, 0.17]} rotation={[0.9, 0, -0.3]} material={smoothMat(c.hair, { roughness: 0.9 })}>
        <coneGeometry args={[0.07, 0.13, 24]} />
      </mesh>
    </group>
  );
}

/** 識別證：紅色掛繩＋白卡 */
function Badge() {
  const c = CHARACTER_COLORS.ajie;
  return (
    <group>
      <Seg from={[-0.08, 0.5, 0.1]} to={[-0.02, 0.27, 0.185]} r={0.009} color={c.lanyard} />
      <Seg from={[0.08, 0.5, 0.1]} to={[0.02, 0.27, 0.185]} r={0.009} color={c.lanyard} />
      <group position={[0, 0.21, 0.2]} rotation={[-0.12, 0, 0]}>
        <Box pos={[0, 0, 0]} size={[0.085, 0.11, 0.008]} color={c.badge} />
        <Box pos={[0, 0.035, 0.005]} size={[0.085, 0.025, 0.004]} color="#2f6fc9" />
        <Box pos={[-0.018, -0.01, 0.005]} size={[0.03, 0.035, 0.003]} color="#c9d4e4" />
      </group>
    </group>
  );
}

export interface AJieSceneProps extends CharacterProps {
  screenTexture?: THREE.Texture | null;
  screenGlow?: number;
  /** 0..1：從偷瞄改成一直盯著螢幕（S03 推近時） */
  lockOn?: number;
  /** 螢幕中心、寬高（世界座標）；預設照 S03 */
  screen: { center: V3; width: number; height: number };
}

/** 阿傑坐在原點、面向 -z 的螢幕（所以整組轉 π：角色本身面向 +z） */
export function AJieAtDesk({ frame, fps, screenTexture, screenGlow, lockOn = 0, screen }: AJieSceneProps) {
  const c = CHARACTER_COLORS.ajie;
  const g: GlancePose = lockOnScreen(glancePose(frame, fps), lockOn);
  const b = breathe(frame, fps, 1.3);
  return (
    <ShadowGroup>
      <Desk width={1.5} depth={0.92} front={-0.3} />
      <Monitor center={screen.center} width={screen.width} height={screen.height} texture={screenTexture} glow={screenGlow} />
      <Keyboard pos={[0.05, DESK_TOP_Y, -0.48]} />
      {/* 文件在阿傑右手邊（世界 +x，因為他面向 -z） */}
      <Papers pos={[0.5, DESK_TOP_Y, -0.5]} rot={0.25} />
      <Mug pos={[-0.55, DESK_TOP_Y, -0.55]} />
      <group rotation={[0, Math.PI, 0]}>
        <OfficeChair />
        <group position={[0, SEAT_HIP_Y + 0.02 + b, 0]}>
          <SeatedLegs pants={c.pants} shoes={c.shoes} />
          <Torso color={c.shirt} collar={c.collar} />
          <Badge />
          {/* 頭：yaw 負值＝轉向自己右手邊的文件 */}
          <Head pitch={0.08 + (1 - g.onScreen) * 0.18} yaw={g.headYaw} eyeShift={g.eyeShift} eyeDown={(1 - g.onScreen) * -0.5}>
            <AJieHair />
          </Head>
          <Arm side={1} pose={{ pitch: 0.95, spread: -0.12, bend: 0.55 }} sleeve={c.shirt} sleeveToElbow={false} />
          <Arm side={-1} pose={{ pitch: 0.85, spread: 0.05, bend: 0.6 }} sleeve={c.shirt} sleeveToElbow={false} />
        </group>
      </group>
    </ShadowGroup>
  );
}

// ───────────── 小騾：Mac 筆電前點滑鼠 ─────────────

function XiaoLuoHair() {
  const detail = useCharacterDetail();
  const c = CHARACTER_COLORS.xiaoluo;
  return (
    <group>
      <HairCap color={c.hair} coverage={1.62} tilt={0.3} scale={1.07} />
      {/* 鮑伯頭兩側 */}
      {[-1, 1].map((s) => (
        <mesh key={s} position={[s * 0.22, -0.1, -0.02]} scale={[0.55, 1.1, 1]} material={smoothMat(c.hair, { roughness: 0.9 })}>
          <sphereGeometry args={[0.13, ...detail.sphere]} />
        </mesh>
      ))}
      {/* 斜瀏海 */}
      <mesh position={[-0.06, 0.17, 0.19]} rotation={[0.85, 0, 0.45]} scale={[1.6, 1, 0.6]} material={smoothMat(c.hair, { roughness: 0.9 })}>
        <sphereGeometry args={[0.08, ...detail.sphere]} />
      </mesh>
    </group>
  );
}

function Hood() {
  const detail = useCharacterDetail();
  const c = CHARACTER_COLORS.xiaoluo;
  return (
    <group>
      <mesh position={[0, 0.5, -0.1]} rotation={[Math.PI / 2 + 0.5, 0, 0]} material={smoothMat(c.hoodieShade)}>
        <torusGeometry args={[0.13, 0.065, ...detail.torus]} />
      </mesh>
      {/* 帽繩 */}
      {[-1, 1].map((s) => (
        <Seg key={s} from={[s * 0.05, 0.47, 0.15]} to={[s * 0.055, 0.32, 0.18]} r={0.008} color="#ffffff" />
      ))}
      {/* 大口袋 */}
      <Box pos={[0, 0.14, 0.16]} size={[0.2, 0.08, 0.03]} color={c.hoodieShade} rot={[-0.15, 0, 0]} />
    </group>
  );
}

/** 小騾坐在原點、面向 -z 的筆電（整組轉 π） */
export function XiaoLuoAtLaptop({ frame, fps, laptopTexture }: CharacterProps & { laptopTexture?: THREE.Texture | null }) {
  const c = CHARACTER_COLORS.xiaoluo;
  const m = mousePose(frame, fps);
  const b = breathe(frame, fps, 2.1);
  // 角色轉了 π：角色的右手在世界 +x
  const mousePos: V3 = [0.36 + m.dx, DESK_TOP_Y, -0.4 + m.dz];
  return (
    <ShadowGroup>
      <Desk width={1.3} depth={0.7} front={-0.3} color="#d8b48a" />
      <group position={[0.02, DESK_TOP_Y, -0.58]}>
        <Laptop texture={laptopTexture} />
      </group>
      <Mouse pos={mousePos} press={m.press} />
      <Mug pos={[-0.45, DESK_TOP_Y, -0.6]} />
      <group rotation={[0, Math.PI, 0]}>
        <OfficeChair />
        <group position={[0, SEAT_HIP_Y + 0.02 + b, 0]}>
          <SeatedLegs pants={c.pants} shoes={c.shoes} />
          <Torso color={c.hoodie} />
          <Hood />
          <Head pitch={0.16} yaw={0.06} eyeDown={-0.3}>
            <XiaoLuoHair />
          </Head>
          {/* 左手放鍵盤、右手握滑鼠（角色右手＝世界 +x） */}
          <Arm side={1} pose={{ pitch: 1.0, spread: -0.18, bend: 0.5 }} sleeve={c.hoodie} sleeveToElbow={false} />
          <Arm
            side={-1}
            pose={{ pitch: 0.98 + m.dz * 2, spread: 0.12 - m.dx * 2, bend: 0.45 }}
            sleeve={c.hoodie}
            sleeveToElbow={false}
            hand={<Seg from={[0, -0.02, 0.03]} to={[0, -0.075 - m.press * 0.01, 0.05 - m.press * 0.015]} r={0.016} color={SKIN} />}
          />
        </group>
      </group>
    </ShadowGroup>
  );
}
