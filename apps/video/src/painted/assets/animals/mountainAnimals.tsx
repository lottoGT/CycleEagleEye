/**
 * 山區小動物 3D 元件（手繪動畫風、無粗黑描邊）：
 * 1. RedBelliedSquirrel（赤腹松鼠）：橄欖褐背、招牌紅褐色肚子、蓬鬆 S 彎大尾巴，會地上跳躍爬樹幹或沿電線跑。
 * 2. FormosanMacaque（台灣獼猴）：灰褐毛、粉暖裸臉、彎曲長尾，坐於山路護欄或路石抓癢張望，車友經過時轉頭追蹤。
 * 3. MaskedPalmCivet（白鼻心）：灰褐長身、深色臉罩配招牌白色鼻樑線、長尾，路邊慢走嗅聞，車友靠近時躲進路旁草叢。
 */
import type { AssetRenderProps } from '../types.js';
import {
  CuteEye,
  GroundShadow,
  PainterlyBush,
  RoadsideUtilityWire,
  RoundedLimb,
  usePainterlyMaterials,
} from './animalPrimitives.js';
import {
  CIVET_BUSH_POS,
  SQUIRREL_TRUNK_POS,
  SQUIRREL_WIRE_HEIGHT_M,
  civetPose,
  macaquePose,
  squirrelPose,
} from './behaviors.js';

// ───────────────────────── 1. 赤腹松鼠（Red-bellied Squirrel） ─────────────────────────

function SquirrelTreeTrunk({ x, z }: { x: number; z: number }) {
  const mats = usePainterlyMaterials({
    bark: '#936d4d',
    barkDark: '#75543a',
    leafDeep: '#428340',
    leafMid: '#5aa648',
    leafBright: '#7bc254',
  });

  return (
    <group position={[x, 0, z]}>
      <GroundShadow radiusX={0.62} radiusZ={0.62} />
      {/* 微彎穩固樹幹 */}
      <mesh position={[0, 1.8, 0]} material={mats.bark}>
        <cylinderGeometry args={[0.2, 0.34, 3.6, 12]} />
      </mesh>
      {/* 樹根微張 */}
      <mesh position={[0.14, 0.16, 0.12]} rotation={[0.3, 0, -0.45]} material={mats.barkDark}>
        <capsuleGeometry args={[0.1, 0.25, 6, 8]} />
      </mesh>
      <mesh position={[-0.18, 0.14, -0.1]} rotation={[-0.25, 0, 0.45]} material={mats.barkDark}>
        <capsuleGeometry args={[0.09, 0.24, 6, 8]} />
      </mesh>
      {/* 橫出棲枝（供松鼠爬上後停歇） */}
      <RoundedLimb from={[0.05, 2.72, 0.02]} to={[0.56, 2.9, 0.14]} radius={0.075} material={mats.bark} />
      <RoundedLimb from={[-0.04, 2.95, -0.04]} to={[-0.62, 3.35, -0.2]} radius={0.07} material={mats.bark} />
      {/* 頂部柔和手繪葉團 */}
      <mesh position={[0, 3.72, 0]} scale={[1.25, 0.9, 1.15]} material={mats.leafMid}>
        <sphereGeometry args={[0.78, 12, 10]} />
      </mesh>
      <mesh position={[-0.58, 3.52, -0.18]} scale={[1.1, 0.85, 1.0]} material={mats.leafDeep}>
        <sphereGeometry args={[0.58, 12, 10]} />
      </mesh>
      <mesh position={[0.5, 3.55, 0.2]} scale={[1.05, 0.85, 1.05]} material={mats.leafBright}>
        <sphereGeometry args={[0.52, 12, 10]} />
      </mesh>
      <mesh position={[0.08, 4.12, -0.05]} scale={[1.0, 0.8, 1.0]} material={mats.leafBright}>
        <sphereGeometry args={[0.54, 12, 10]} />
      </mesh>
    </group>
  );
}

export function RedBelliedSquirrel({ frame, fps, seed, reactFrame }: AssetRenderProps) {
  const pose = squirrelPose(frame, reactFrame, fps, seed);
  const mats = usePainterlyMaterials({
    fur: '#9c7a54',
    furLight: '#c4a47b',
    redBelly: '#db5c2f',
    earInner: '#cfa780',
    nose: '#45352d',
    paw: '#7e6042',
  });

  const [px, py, pz] = pose.position;

  return (
    <group>
      {pose.mode === 'tree' ? (
        <SquirrelTreeTrunk x={SQUIRREL_TRUNK_POS[0]} z={SQUIRREL_TRUNK_POS[1]} />
      ) : (
        <RoadsideUtilityWire x={-0.35} height={SQUIRREL_WIRE_HEIGHT_M} halfSpanZ={2.8} />
      )}

      {/* 地面投影陰影 */}
      <GroundShadow
        radiusX={0.34}
        radiusZ={0.44}
        heightAboveGround={py}
        position={[px, 0.015, pz]}
      />

      {/* 赤腹松鼠本體（整體略放大 1.32× 讓鏡頭清晰辨識紅腹與大尾巴） */}
      <group position={[px, py, pz]} rotation={[0, pose.yaw, 0]} scale={1.32}>
        <group position={[0, 0.24, 0]} rotation={[pose.bodyPitch, 0, 0]}>
          {/* 圓潤橄欖褐軀幹 */}
          <mesh scale={[0.92, 0.96, 1.38]} material={mats.fur}>
            <sphereGeometry args={[0.2, 14, 12]} />
          </mesh>
          {/* 招牌栗紅色肚子（赤腹特徵） */}
          <mesh position={[0, -0.04, 0.08]} scale={[0.88, 0.86, 1.12]} material={mats.redBelly}>
            <sphereGeometry args={[0.17, 14, 12]} />
          </mesh>
          {/* 溫暖胸口紅腹延伸 */}
          <mesh position={[0, 0.015, 0.165]} scale={[0.74, 0.72, 0.7]} material={mats.redBelly}>
            <sphereGeometry args={[0.14, 12, 10]} />
          </mesh>

          {/* 頭部骨架 */}
          <group
            position={[0, 0.16, 0.25]}
            rotation={[pose.headPitch, pose.headYaw, 0]}
          >
            <mesh scale={[0.95, 0.92, 1.08]} material={mats.fur}>
              <sphereGeometry args={[0.145, 12, 10]} />
            </mesh>
            {/* 可愛圓吻與小鼻 */}
            <mesh position={[0, -0.025, 0.125]} scale={[0.85, 0.75, 0.95]} material={mats.furLight}>
              <sphereGeometry args={[0.075, 10, 8]} />
            </mesh>
            <mesh position={[0, -0.01, 0.185]} material={mats.nose}>
              <sphereGeometry args={[0.025, 8, 6]} />
            </mesh>
            {/* 圓滾滾亮眼睛 */}
            <CuteEye position={[-0.088, 0.032, 0.088]} radius={0.032} />
            <CuteEye position={[0.088, 0.032, 0.088]} radius={0.032} />
            {/* 圓潤豎耳 */}
            {([-1, 1] as const).map((side) => (
              <group key={side} position={[side * 0.085, 0.12, -0.02]} rotation={[0.12, 0, -side * 0.2]}>
                <mesh scale={[0.7, 1.15, 0.55]} material={mats.fur}>
                  <sphereGeometry args={[0.055, 8, 8]} />
                </mesh>
                <mesh position={[0, 0, 0.016]} scale={[0.45, 0.85, 0.35]} material={mats.earInner}>
                  <sphereGeometry args={[0.048, 8, 6]} />
                </mesh>
              </group>
            ))}
          </group>

          {/* 四肢 */}
          {([-1, 1] as const).map((side) => (
            <group key={`legs-${side}`}>
              {/* 前爪 */}
              <group
                position={[side * 0.12, -0.06, 0.14]}
                rotation={[pose.frontLegAngle * side * 0.5 + pose.frontLegAngle * 0.5, 0, 0]}
              >
                <RoundedLimb from={[0, 0, 0]} to={[0, -0.14, 0.06]} radius={0.038} material={mats.paw} />
              </group>
              {/* 後腿（較圓厚、適合跳躍） */}
              <group
                position={[side * 0.14, -0.05, -0.13]}
                rotation={[pose.backLegAngle, 0, 0]}
              >
                <mesh position={[0, -0.04, 0]} scale={[0.85, 1.1, 1.05]} material={mats.fur}>
                  <sphereGeometry args={[0.085, 10, 8]} />
                </mesh>
                <RoundedLimb from={[0, -0.08, 0]} to={[0, -0.17, 0.07]} radius={0.042} material={mats.paw} />
              </group>
            </group>
          ))}

          {/* 招牌超蓬鬆 S 彎大尾巴 */}
          <group
            position={[0, 0.02, -0.22]}
            rotation={[pose.tailWagX + pose.spineFlex, pose.tailWagY, 0]}
          >
            <mesh position={[0, 0.08, -0.08]} scale={[0.85, 0.9, 1.1]} material={mats.fur}>
              <sphereGeometry args={[0.11, 10, 8]} />
            </mesh>
            <mesh position={[0, 0.24, -0.18]} scale={[0.98, 1.1, 1.15]} material={mats.fur}>
              <sphereGeometry args={[0.135, 10, 8]} />
            </mesh>
            <mesh position={[0, 0.42, -0.15]} scale={[1.05, 1.15, 1.12]} material={mats.fur}>
              <sphereGeometry args={[0.148, 10, 8]} />
            </mesh>
            <mesh position={[0, 0.56, -0.05]} scale={[0.96, 1.02, 1.08]} material={mats.furLight}>
              <sphereGeometry args={[0.135, 10, 8]} />
            </mesh>
            <mesh position={[0, 0.62, 0.07]} scale={[0.85, 0.85, 0.95]} material={mats.furLight}>
              <sphereGeometry args={[0.105, 10, 8]} />
            </mesh>
          </group>
        </group>
      </group>
    </group>
  );
}

// ───────────────────────── 2. 台灣獼猴（Formosan Macaque） ─────────────────────────

function MountainGuardrailProp() {
  const mats = usePainterlyMaterials({
    post: '#8e9aa6',
    rail: '#c2ccd6',
    railShade: '#a4b1be',
    reflector: '#f4c542',
  });

  return (
    <group>
      <GroundShadow radiusX={0.42} radiusZ={1.05} />
      {/* 兩根路邊立柱 */}
      {([-0.72, 0.72] as const).map((zPos, i) => (
        <mesh key={i} position={[0, 0.48, zPos]} material={mats.post}>
          <cylinderGeometry args={[0.075, 0.085, 0.96, 10]} />
        </mesh>
      ))}
      {/* 圓潤波浪型護欄橫桿 */}
      <mesh position={[0, 0.84, 0]} material={mats.rail}>
        <boxGeometry args={[0.18, 0.24, 1.95]} />
      </mesh>
      <mesh position={[0.07, 0.84, 0]} material={mats.railShade}>
        <boxGeometry args={[0.06, 0.08, 1.96]} />
      </mesh>
      {/* 黃色反光標記（純幾何色塊，無文字） */}
      <mesh position={[0.1, 0.86, 0.56]} material={mats.reflector}>
        <boxGeometry args={[0.02, 0.1, 0.16]} />
      </mesh>
      <mesh position={[0.1, 0.86, -0.56]} material={mats.reflector}>
        <boxGeometry args={[0.02, 0.1, 0.16]} />
      </mesh>
    </group>
  );
}

function RoadsideRockProp() {
  const mats = usePainterlyMaterials({
    rock: '#848c8a',
    moss: '#608c47',
  });
  return (
    <group>
      <GroundShadow radiusX={0.68} radiusZ={0.62} />
      <mesh position={[0, 0.22, 0]} scale={[1.2, 0.72, 1.05]} material={mats.rock}>
        <dodecahedronGeometry args={[0.48, 1]} />
      </mesh>
      <mesh position={[-0.22, 0.34, -0.14]} scale={[1.1, 0.45, 0.95]} material={mats.moss}>
        <sphereGeometry args={[0.26, 10, 8]} />
      </mesh>
    </group>
  );
}

export function FormosanMacaque({ perched, frame, fps, seed, reactFrame }: AssetRenderProps) {
  const pose = macaquePose(frame, reactFrame, fps, seed);
  const mats = usePainterlyMaterials({
    fur: '#9f9680',
    furDark: '#7d7563',
    belly: '#ddd4bf',
    face: '#eba98d',
    cheek: '#e48d79',
    paw: '#dca287',
    nose: '#8e594a',
  });

  const [px, py, pz] = pose.position;

  return (
    <group>
      {!perched && (pose.onGuardrail ? <MountainGuardrailProp /> : <RoadsideRockProp />)}

      {/* 坐姿台灣獼猴（整體比例 1.18×，清楚展現粉暖臉部、抓癢手勢與轉頭追蹤） */}
      <group position={[px, perched ? 0 : py, pz]} rotation={[0, pose.torsoYaw, 0]} scale={1.18}>
        <group rotation={[pose.torsoLean, 0, 0]} scale={[1, pose.breathScaleY, 1]}>
          {/* 圓潤臀部與身體 */}
          <mesh position={[0, 0.22, -0.02]} scale={[1.05, 0.92, 0.98]} material={mats.fur}>
            <sphereGeometry args={[0.25, 14, 12]} />
          </mesh>
          <mesh position={[0, 0.44, 0.02]} scale={[0.96, 1.12, 0.88]} material={mats.fur}>
            <sphereGeometry args={[0.24, 14, 12]} />
          </mesh>
          {/* 淺米灰肚皮 */}
          <mesh position={[0, 0.38, 0.13]} scale={[0.8, 1.0, 0.65]} material={mats.belly}>
            <sphereGeometry args={[0.19, 12, 10]} />
          </mesh>

          {/* 頭部骨架（可轉頭看車友） */}
          <group
            position={[0, 0.78, 0.06]}
            rotation={[pose.headPitch, pose.headYaw, pose.headRoll]}
          >
            {/* 橄欖灰圓頭與臉頰絨毛 */}
            <mesh scale={[1.02, 0.98, 1.0]} material={mats.fur}>
              <sphereGeometry args={[0.21, 14, 12]} />
            </mesh>
            <mesh position={[0, -0.03, 0.02]} scale={[1.18, 0.74, 0.85]} material={mats.belly}>
              <sphereGeometry args={[0.17, 10, 8]} />
            </mesh>
            {/* 粉暖色裸臉面罩 */}
            <mesh position={[0, 0.01, 0.12]} scale={[0.94, 0.88, 0.7]} material={mats.face}>
              <sphereGeometry args={[0.165, 12, 10]} />
            </mesh>
            {/* 圓吻口鼻 */}
            <mesh position={[0, -0.06, 0.2]} scale={[0.85, 0.68, 0.82]} material={mats.face}>
              <sphereGeometry args={[0.095, 10, 8]} />
            </mesh>
            {/* 可愛紅暈雙頰 */}
            <mesh position={[-0.1, -0.02, 0.18]} scale={[1, 0.75, 0.5]} material={mats.cheek}>
              <sphereGeometry args={[0.042, 8, 6]} />
            </mesh>
            <mesh position={[0.1, -0.02, 0.18]} scale={[1, 0.75, 0.5]} material={mats.cheek}>
              <sphereGeometry args={[0.042, 8, 6]} />
            </mesh>
            {/* 小鼻孔 */}
            <mesh position={[-0.018, -0.035, 0.27]} material={mats.nose}>
              <sphereGeometry args={[0.014, 6, 6]} />
            </mesh>
            <mesh position={[0.018, -0.035, 0.27]} material={mats.nose}>
              <sphereGeometry args={[0.014, 6, 6]} />
            </mesh>
            {/* 有神雙眼 */}
            <CuteEye position={[-0.068, 0.045, 0.2]} radius={0.036} />
            <CuteEye position={[0.068, 0.045, 0.2]} radius={0.036} />
            {/* 兩側粉圓耳 */}
            {([-1, 1] as const).map((side) => (
              <mesh
                key={side}
                position={[side * 0.21, 0.02, -0.01]}
                scale={[0.55, 0.9, 0.8]}
                material={mats.face}
              >
                <sphereGeometry args={[0.072, 10, 8]} />
              </mesh>
            ))}
          </group>

          {/* 右臂（抓癢臂：抬起伸向臉頰／頭側並上下微晃） */}
          <group
            position={[-0.21, 0.56, 0.04]}
            rotation={[-pose.rightArmRaise * 0.92, 0, -0.14 + pose.rightArmRaise * 0.18]}
          >
            <RoundedLimb from={[0, 0, 0]} to={[-0.04, -0.21, 0.09]} radius={0.056} material={mats.fur} />
            <group
              position={[-0.04, -0.21, 0.09]}
              rotation={[-pose.rightArmRaise * 0.85 + pose.rightArmScratchOsc, 0, 0.72 * Math.min(1, pose.rightArmRaise)]}
            >
              <RoundedLimb from={[0, 0, 0]} to={[0.07, -0.18, 0.09]} radius={0.046} material={mats.fur} />
              <mesh position={[0.08, -0.2, 0.11]} material={mats.paw}>
                <sphereGeometry args={[0.054, 8, 8]} />
              </mesh>
            </group>
          </group>

          {/* 左臂（自然搭在膝蓋／護欄上） */}
          <group position={[0.22, 0.56, 0.04]} rotation={[-pose.leftArmRest, 0, 0.16]}>
            <RoundedLimb from={[0, 0, 0]} to={[0.05, -0.24, 0.12]} radius={0.058} material={mats.fur} />
            <RoundedLimb from={[0.05, -0.24, 0.12]} to={[0.02, -0.42, 0.22]} radius={0.048} material={mats.fur} />
            <mesh position={[0.02, -0.44, 0.24]} material={mats.paw}>
              <sphereGeometry args={[0.054, 8, 8]} />
            </mesh>
          </group>

          {/* 彎曲坐姿雙腿 */}
          {([-1, 1] as const).map((side) => (
            <group key={`hind-${side}`} position={[side * 0.15, 0.14, 0.08]}>
              <RoundedLimb from={[0, 0, 0]} to={[side * 0.05, 0.04, 0.22]} radius={0.072} material={mats.fur} />
              <RoundedLimb from={[side * 0.05, 0.04, 0.22]} to={[side * 0.03, -0.22, 0.24]} radius={0.054} material={mats.fur} />
              <mesh position={[side * 0.03, -0.25, 0.28]} scale={[0.9, 0.65, 1.35]} material={mats.paw}>
                <sphereGeometry args={[0.056, 8, 6]} />
              </mesh>
            </group>
          ))}

          {/* 垂掛擺動的中長尾巴 */}
          <group position={[0, 0.14, -0.22]} rotation={[0.18, pose.tailSway, pose.tailSway * 0.6]}>
            <RoundedLimb from={[0, 0, 0]} to={[0, -0.24, -0.14]} radius={0.044} material={mats.furDark} />
            <RoundedLimb from={[0, -0.24, -0.14]} to={[0, -0.52, -0.16]} radius={0.038} material={mats.furDark} />
            <RoundedLimb from={[0, -0.52, -0.16]} to={[0, -0.68, -0.04]} radius={0.032} material={mats.furDark} />
          </group>
        </group>
      </group>
    </group>
  );
}

// ───────────────────────── 3. 白鼻心（Masked Palm Civet） ─────────────────────────

export function MaskedPalmCivet({ frame, fps, seed, reactFrame }: AssetRenderProps) {
  const pose = civetPose(frame, reactFrame, fps, seed);
  const mats = usePainterlyMaterials({
    coat: '#9a846b',
    coatLight: '#b59f84',
    darkMask: '#483f3a',
    whiteStripe: '#faf6ec',
    nose: '#59413f',
  });

  const [px, py, pz] = pose.position;
  const bodyHeightY = 0.36 * (1 - pose.crouch * 0.42);
  const s = 1.15 * pose.visibilityScale;

  return (
    <group>
      {/* 路邊手繪灌木草叢（白鼻心受驚後躲入） */}
      <PainterlyBush
        position={[CIVET_BUSH_POS[0], 0, CIVET_BUSH_POS[1]]}
        scale={1.15}
        rustle={pose.bushRustle}
      />

      <GroundShadow
        radiusX={0.44 * pose.visibilityScale}
        radiusZ={0.78 * pose.visibilityScale}
        position={[px, 0.015, pz]}
        opacityScale={pose.visibilityScale}
      />

      {/* 白鼻心本體 */}
      <group position={[px, py, pz]} rotation={[0, pose.yaw, 0]} scale={s}>
        <group position={[0, bodyHeightY, 0]}>
          {/* 纖長圓潤軀幹 */}
          <mesh scale={[0.88, 0.85, 1.95]} material={mats.coat}>
            <sphereGeometry args={[0.24, 14, 12]} />
          </mesh>
          <mesh position={[0, -0.06, 0.02]} scale={[0.76, 0.68, 1.58]} material={mats.coatLight}>
            <sphereGeometry args={[0.21, 12, 10]} />
          </mesh>

          {/* 頭部：深色臉罩 ＋ 醒目白色鼻樑線 ＋ 白頰斑 */}
          <group
            position={[0, 0.1, 0.48]}
            rotation={[pose.headPitch, pose.headYaw, 0]}
          >
            {/* 深褐頭與臉罩 */}
            <mesh scale={[0.92, 0.86, 1.12]} material={mats.darkMask}>
              <sphereGeometry args={[0.175, 14, 12]} />
            </mesh>
            {/* 略尖可愛口鼻 */}
            <mesh position={[0, -0.035, 0.16]} scale={[0.74, 0.65, 1.15]} material={mats.darkMask}>
              <sphereGeometry args={[0.105, 12, 10]} />
            </mesh>
            {/* 招牌白色鼻樑線（從額頂貫穿至鼻尖） */}
            <mesh position={[0, 0.068, 0.145]} rotation={[0.42, 0, 0]} scale={[0.42, 0.38, 1.55]} material={mats.whiteStripe}>
              <capsuleGeometry args={[0.052, 0.11, 6, 8]} />
            </mesh>
            <mesh position={[0, 0.015, 0.215]} rotation={[Math.PI / 2 - 0.18, 0, 0]} material={mats.whiteStripe}>
              <capsuleGeometry args={[0.026, 0.095, 6, 8]} />
            </mesh>
            {/* 雙側白頰斑與眉點 */}
            {([-1, 1] as const).map((side) => (
              <group key={side}>
                <mesh position={[side * 0.115, -0.035, 0.095]} scale={[0.7, 0.6, 0.9]} material={mats.whiteStripe}>
                  <sphereGeometry args={[0.062, 8, 6]} />
                </mesh>
                <mesh position={[side * 0.065, 0.088, 0.11]} scale={[0.8, 0.55, 0.7]} material={mats.whiteStripe}>
                  <sphereGeometry args={[0.034, 8, 6]} />
                </mesh>
              </group>
            ))}
            {/* 小鼻頭 */}
            <mesh position={[0, -0.025, 0.28]} material={mats.nose}>
              <sphereGeometry args={[0.028, 8, 6]} />
            </mesh>
            {/* 眼睛 */}
            <CuteEye position={[-0.088, 0.032, 0.142]} radius={0.032} />
            <CuteEye position={[0.088, 0.032, 0.142]} radius={0.032} />
            {/* 圓潤深色雙耳 */}
            {([-1, 1] as const).map((side) => (
              <mesh
                key={side}
                position={[side * 0.11, 0.13, -0.02]}
                scale={[0.8, 0.95, 0.5]}
                material={mats.darkMask}
              >
                <sphereGeometry args={[0.062, 8, 8]} />
              </mesh>
            ))}
          </group>

          {/* 四肢深色短腿 */}
          {([-1, 1] as const).map((side) => (
            <group key={`civet-legs-${side}`}>
              <group
                position={[side * 0.13, -0.06, 0.26]}
                rotation={[pose.gaitAngle * side, 0, 0]}
              >
                <RoundedLimb
                  from={[0, 0, 0]}
                  to={[0, -0.26 * (1 - pose.crouch * 0.45), 0.02]}
                  radius={0.048}
                  material={mats.darkMask}
                />
              </group>
              <group
                position={[side * 0.14, -0.05, -0.26]}
                rotation={[-pose.gaitAngle * side, 0, 0]}
              >
                <RoundedLimb
                  from={[0, 0, 0]}
                  to={[0, -0.27 * (1 - pose.crouch * 0.45), -0.02]}
                  radius={0.052}
                  material={mats.darkMask}
                />
              </group>
            </group>
          ))}

          {/* 招牌圓長尾（基部灰褐 → 尾端漸深褐） */}
          <group position={[0, 0.02, -0.44]} rotation={[0.12, pose.tailSway, 0]}>
            <RoundedLimb from={[0, 0, 0]} to={[0, -0.04, -0.34]} radius={0.064} material={mats.coat} />
            <group position={[0, -0.04, -0.34]} rotation={[0.05, pose.tailSway * 0.8, 0]}>
              <RoundedLimb from={[0, 0, 0]} to={[0, -0.02, -0.34]} radius={0.052} material={mats.darkMask} />
              <RoundedLimb from={[0, -0.02, -0.34]} to={[0, 0.04, -0.6]} radius={0.04} material={mats.darkMask} />
            </group>
          </group>
        </group>
      </group>
    </group>
  );
}
