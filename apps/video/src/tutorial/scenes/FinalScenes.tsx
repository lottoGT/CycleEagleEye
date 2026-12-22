import { ThreeCanvas } from '@remotion/three';
import { AbsoluteFill, Img, Loop, OffthreadVideo, interpolate, useCurrentFrame, useVideoConfig } from 'remotion';
import { tutorialAssetUrl } from '../assets.js';
import { AJieAtDesk, Grandma, XiaoLuoAtLaptop, Xiaoguang } from '../characters/Characters.js';
import { CharacterDetail } from '../characters/detail.js';
import { Floor, FrameCamera, GL_OPTIONS, WarmLights } from '../characters/Stage.js';
import { useImageTexture } from '../characters/useImageTexture.js';
import { DeviceFrame } from '../components/DeviceFrames.js';
import { CopyrightCorner, Placeholder } from '../components/Basics.js';
import { S03_SCREEN } from '../v1proto/camera.js';
import { SPECTATOR_COPYRIGHT } from '../v1proto/constants.js';
import { S01Shot } from '../v1proto/ShotS01.js';
import { S03Shot, spectatorFrameUrl } from '../v1proto/ShotS03.js';
import type { SceneProps } from './V1Scenes.js';

const forest = '#10372f';
const paper = '#fff7e7';
const gold = '#ffe199';
const source = (name: string) => tutorialAssetUrl(`v1/screen/${name}`);
const labelStyle = { fontSize: 48, fontWeight: 800 } as const;

export function Riding({ shot }: SceneProps) {
  return <S01Shot durationInFrames={shot.durationInFrames} />;
}

export function Broadcast({ shot }: SceneProps) {
  return <S03Shot durationInFrames={shot.durationInFrames} useFrames />;
}

function Heading({ children }: { children: React.ReactNode }) {
  return <div style={{ position: 'absolute', top: 54, left: 80, fontSize: 72, fontWeight: 900, lineHeight: 1.15 }}>{children}</div>;
}

function People({ scene }: { scene: 'family' | 'roles' | 'chat' }) {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const live = useImageTexture(spectatorFrameUrl(80, true));
  const chat = scene === 'chat';
  const roles = scene === 'roles';
  return <ThreeCanvas width={width} height={height} dpr={1} gl={GL_OPTIONS} shadows camera={{ near: 0.05, far: 80 }}>
    <FrameCamera position={[0, 2.2, roles ? 8 : 6.7]} target={[0, 0.6, 0]} fov={28} />
    <WarmLights shadowSpan={5} /><Floor color="#e9cfa8" />
    <CharacterDetail distant>
      {roles && <>
        <group position={[-2.4, 0, 0]} rotation={[0, 2.5, 0]}><XiaoLuoAtLaptop frame={frame} fps={fps} /></group>
        <group rotation={[0, -0.5, 0]}><Xiaoguang frame={frame} fps={fps} /></group>
      </>}
      <group position={[roles ? 2.45 : -1.35, 0, 0]} rotation={[0, 0.24, 0]}>
        <Grandma frame={frame} fps={fps} phoneTexture={live} />
      </group>
      {!roles && !chat && <group position={[1.4, 0, 0]} rotation={[0, 2.15, 0]}>
        <AJieAtDesk frame={frame} fps={fps} screen={S03_SCREEN} screenTexture={live} />
      </group>}
    </CharacterDetail>
  </ThreeCanvas>;
}

function PeopleBackdrop({ scene }: { scene: 'family' | 'roles' | 'chat' }) {
  return <AbsoluteFill style={{ background: 'linear-gradient(135deg, #fff4dd, #ecd5ad)', color: forest }}>
    <People scene={scene} />
    <CopyrightCorner text={SPECTATOR_COPYRIGHT} />
  </AbsoluteFill>;
}

export function Family() {
  return <AbsoluteFill style={{ color: forest }}>
    <PeopleBackdrop scene="family" /><Heading>你們騎到哪裡了？</Heading>
  </AbsoluteFill>;
}

export function RideRoles() {
  return <AbsoluteFill style={{ color: forest }}>
    <PeopleBackdrop scene="roles" /><Heading>一次約騎，三種參與方式</Heading>
    <div style={{ position: 'absolute', left: 64, right: 64, top: 201, display: 'flex', justifyContent: 'space-around' }}>
      {['主辦人開團', '車友分享位置', '親友看轉播'].map((text) => <div key={text} style={{ ...labelStyle, background: paper, padding: '4px 24px', borderRadius: 100 }}>{text}</div>)}
    </div>
  </AbsoluteFill>;
}

export function Spectator({ shot }: SceneProps) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const section = frame < shot.lines[1]!.startFrame ? 0 : frame < shot.lines[2]!.startFrame ? 1 : 2;
  return <AbsoluteFill style={{ background: forest, color: paper }}>
    <Heading>{['沿著路線找車友', '名次與集團', '坡度圖與沿線攝影機'][section]}</Heading>
    <div style={{ position: 'absolute', left: 80, top: 182, width: 1320, height: 550, overflow: 'hidden', borderRadius: 20 }}>
      <Loop durationInFrames={Math.round(4.6 * fps)}><OffthreadVideo muted src={source('broadcast.mp4')} style={{ width: '100%' }} /></Loop>
    </div>
    <div style={{ position: 'absolute', left: 1440, right: 80, top: 183, height: 536, display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: 22 }}>
      {section === 0 ? <><div style={{ fontSize: 94, color: gold }}>●</div><div style={labelStyle}>一個光點<br />一位車友</div></> :
        section === 1 ? <Img src={source('rank.png')} style={{ maxHeight: 480, objectFit: 'contain' }} /> :
        <><Img src={source('camera.png')} /><Img src={source('elevation.png')} /></>}
    </div>
    <CopyrightCorner text={SPECTATOR_COPYRIGHT} />
  </AbsoluteFill>;
}

export function Chat() {
  const { fps } = useVideoConfig();
  return <AbsoluteFill style={{ color: forest }}>
    <PeopleBackdrop scene="chat" />
    <Heading>在聊天室留一句加油</Heading>
    <div style={{ position: 'absolute', top: 170, left: 1080, height: 540, width: 520, background: paper, borderRadius: 24, overflow: 'hidden' }}>
      <Loop durationInFrames={Math.round(3.6 * fps)}><OffthreadVideo muted src={source('chat.mp4')} style={{ width: '100%', height: '100%', objectFit: 'contain' }} /></Loop>
    </div>
  </AbsoluteFill>;
}

const TRAFFIC_COPYRIGHT =
  '© EOX Sentinel-2 cloudless (CC BY 4.0) · 地形 © Cesium ion · 即時路況：交通部 TDX（政府資料開放授權第 1 版）';
const ALERTS_COPYRIGHT =
  '道路管制與事件：交通部 TDX、交通部公路局（政府資料開放授權第 1 版）';

const TRAFFIC_SWATCHES = [
  { color: '#22c55e', label: '順暢' },
  { color: '#f59e0b', label: '車多' },
  { color: '#ea4315', label: '壅塞' },
  { color: '#c026d3', label: '封閉' },
] as const;

export function TrafficPreview({ shot, available }: SceneProps) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const split = shot.lines[1]?.startFrame ?? Math.round(shot.durationInFrames / 2);
  const second = frame >= split;
  const hasTraffic = available.has('v1/screen/traffic-live.mp4');
  const hasAlerts = available.has('v1/screen/road-alerts.png');
  const panY = interpolate(
    frame,
    [split + Math.round(0.6 * fps), Math.max(split + Math.round(1.5 * fps), shot.durationInFrames - Math.round(1.1 * fps))],
    [0, -395],
    { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' },
  );

  return <AbsoluteFill style={{ background: forest, color: paper }}>
    <Heading>{second ? '主辦人道路管制提醒' : '觀戰室即時車流模擬'}</Heading>
    <div style={{ position: 'absolute', top: 68, right: 80, color: gold, fontSize: 40, fontWeight: 800 }}>
      {second ? '公路局管制路段與時段' : '交通部 TDX 即時路況'}
    </div>
    {!second ? <>
      <div style={{
        position: 'absolute', left: 80, top: 152, width: 936, height: 478,
        overflow: 'hidden', borderRadius: 20, boxShadow: '0 14px 36px rgba(0,0,0,0.35)',
        border: '3px solid rgba(255,247,231,0.22)',
      }}>
        {hasTraffic
          ? <Loop durationInFrames={Math.round(8 * fps)}><OffthreadVideo muted src={source('traffic-live.mp4')} style={{ width: '100%', height: '100%', objectFit: 'cover' }} /></Loop>
          : <Placeholder pending="觀戰室 3D 即時模擬車流（v1/screen/traffic-live.mp4）" />}
      </div>
      <div style={{
        position: 'absolute', left: 1052, right: 80, top: 152, height: 478,
        display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: 24,
      }}>
        <div style={{ display: 'flex', flexWrap: 'nowrap', gap: 12 }}>
          {TRAFFIC_SWATCHES.map((s) => (
            <div key={s.label} style={{
              display: 'flex', alignItems: 'center', gap: 10,
              background: 'rgba(255,247,231,0.12)', borderRadius: 14, padding: '10px 18px',
              fontSize: 32, fontWeight: 800, whiteSpace: 'nowrap',
            }}>
              <span style={{ width: 20, height: 20, borderRadius: 99, background: s.color, display: 'inline-block' }} />
              <span>{s.label}</span>
            </div>
          ))}
        </div>
        <div style={{ fontSize: 46, fontWeight: 900, lineHeight: 1.32, color: gold }}>
          依 TDX 即時路況<br />路線上模擬雙向車流
        </div>
        <div style={{ fontSize: 34, fontWeight: 700, lineHeight: 1.42, color: paper, opacity: 0.92 }}>
          順暢、車多、壅塞即時著色，<br />無資料路段誠實標灰。
        </div>
      </div>
    </> : <>
      <div style={{
        position: 'absolute', left: 80, top: 152, width: 1020, height: 478,
        overflow: 'hidden', borderRadius: 20, background: '#fdf9f0',
        boxShadow: '0 14px 36px rgba(0,0,0,0.35)', border: '3px solid rgba(255,247,231,0.28)',
      }}>
        {hasAlerts
          ? <Img src={source('road-alerts.png')} style={{ width: '100%', height: 'auto', display: 'block', transform: `translateY(${panY}px)` }} />
          : <Placeholder pending="主辦人頁道路管制提醒（v1/screen/road-alerts.png）" />}
      </div>
      <div style={{
        position: 'absolute', left: 1136, right: 80, top: 152, height: 478,
        display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: 16,
      }}>
        {[
          { badge: '管制路段', body: '標出公路局管制與施工里程' },
          { badge: '管制時段', body: '清楚列出封閉與整點放行時間' },
          { badge: '時段比對', body: '自動提醒活動是否落在管制內' },
        ].map((item) => (
          <div key={item.badge} style={{
            background: 'rgba(255,247,231,0.12)', borderRadius: 16, padding: '14px 22px',
            borderLeft: `8px solid ${gold}`,
          }}>
            <div style={{ fontSize: 28, fontWeight: 900, color: gold }}>{item.badge}</div>
            <div style={{ fontSize: 34, fontWeight: 800, color: paper, marginTop: 4, lineHeight: 1.28 }}>{item.body}</div>
          </div>
        ))}
      </div>
    </>}
    <CopyrightCorner text={second ? ALERTS_COPYRIGHT : TRAFFIC_COPYRIGHT} />
  </AbsoluteFill>;
}

export function Devices({ shot }: SceneProps) {
  const frame = useCurrentFrame();
  const reply = frame >= shot.lines[1]!.startFrame;
  const x = interpolate(frame, [shot.lines[1]!.startFrame, shot.durationInFrames], [1540, -360], { extrapolateLeft: 'clamp' });
  return <AbsoluteFill style={{ background: '#183d46', color: paper }}>
    <Heading>{reply ? '車手回話，親友也看得到' : '一則加油，三種裝置都收得到'}</Heading>
    <div style={{ position: 'absolute', top: 75, right: 80, fontSize: 36, color: gold }}>訊息示意</div>
    <div style={{ position: 'absolute', top: 215, left: 80, right: 80, display: 'flex', gap: 32 }}>
      {([
        ['phone', '手機', '用邀請連結打開網頁'],
        ['karoo', 'Karoo', '從邀請連結下載專屬 App'],
        ['garmin', 'Garmin', '從 Connect IQ 商店下載追蹤程式'],
      ] as const).map(([kind, name, how]) => <div key={kind} style={{
        flex: 1, display: 'flex', alignItems: 'center', gap: 26, borderRadius: 24, background: paper,
        color: forest, padding: '30px 26px', minHeight: 315,
      }}>
        <DeviceFrame kind={kind} width={124} shadow={false} wordmark={false}>
          <div style={{ height: '100%', display: 'grid', placeItems: 'center', background: '#d7e8dc', fontSize: 38, fontWeight: 800 }}>
            {reply && kind === 'phone' ? '收到！' : '加油！'}
          </div>
        </DeviceFrame>
        <div style={{ flex: 1 }}>
          <div style={{ fontSize: 56, fontWeight: 900 }}>{name}</div>
          <div style={{ fontSize: 36, lineHeight: 1.4, marginTop: 12 }}>{how}</div>
        </div>
      </div>)}
    </div>
    {reply && <div style={{ position: 'absolute', top: 587, left: x, ...labelStyle, borderRadius: 90, padding: '8px 36px', background: gold, color: forest }}>小光：收到！</div>}
  </AbsoluteFill>;
}
