/**
 * 火柴人動作展示（`tutorial-stickman`）：一次顯示一個動作，給人審畫風、截靜態圖用。
 * 用 inputProps `{ pose: 'riding' | 'sofa' | 'desk' | 'cheer' | 'mac' | 'all' }` 選擇。
 */
import { AbsoluteFill } from 'remotion';
import { FONT_FAMILY, RIDER_JERSEYS } from './theme.js';
import { CheerScene, DeskScene, MacHostScene, RidingScene, SofaPhoneScene } from './stickman/Scenes.js';

export type StickmanPose = 'riding' | 'sofa' | 'desk' | 'cheer' | 'mac' | 'all';

export const STICKMAN_POSES: readonly Exclude<StickmanPose, 'all'>[] = ['riding', 'sofa', 'desk', 'cheer', 'mac'];

export const STICKMAN_POSE_LABELS: Record<Exclude<StickmanPose, 'all'>, string> = {
  riding: '騎公路車（踏板繞圈、輪子轉、背景後捲）',
  sofa: '坐沙發看手機',
  desk: '辦公桌前看電腦',
  cheer: '揮手加油＋聊天泡泡',
  mac: '主辦人坐在 Mac 前',
};

function PoseScene({ pose }: { pose: Exclude<StickmanPose, 'all'> }) {
  switch (pose) {
    case 'riding':
      return <RidingScene shirt={RIDER_JERSEYS.a} teammates={[RIDER_JERSEYS.b]} device="karoo" />;
    case 'sofa':
      return <SofaPhoneScene shirt="#f59e0b" bubble={{ text: '你們騎到哪裡了？', at: 10 }} />;
    case 'desk':
      return <DeskScene shirt="#6366f1" bubble={{ text: '騎到哪了？', at: 10 }} />;
    case 'cheer':
      return <CheerScene shirt="#22c55e" bubble={{ text: '加油！', at: 8 }} bothHands />;
    case 'mac':
      return <MacHostScene shirt="#8b5cf6" />;
  }
}

export function StickmanGallery({ pose = 'all' }: { pose?: StickmanPose }) {
  if (pose !== 'all') {
    return (
      <AbsoluteFill style={{ fontFamily: FONT_FAMILY }}>
        <PoseScene pose={pose} />
        <div style={{ position: 'absolute', left: 40, top: 32, background: 'rgba(15,23,42,0.75)', color: '#fff', fontSize: 40, fontWeight: 800, padding: '10px 24px', borderRadius: 16 }}>
          {STICKMAN_POSE_LABELS[pose]}
        </div>
      </AbsoluteFill>
    );
  }
  return (
    <AbsoluteFill style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gridTemplateRows: 'repeat(2, 1fr)', gap: 8, background: '#0f172a', fontFamily: FONT_FAMILY }}>
      {STICKMAN_POSES.map((p) => (
        <div key={p} style={{ position: 'relative', overflow: 'hidden' }}>
          <PoseScene pose={p} />
          <div style={{ position: 'absolute', left: 12, top: 10, background: 'rgba(15,23,42,0.75)', color: '#fff', fontSize: 22, fontWeight: 700, padding: '4px 12px', borderRadius: 10 }}>
            {STICKMAN_POSE_LABELS[p]}
          </div>
        </div>
      ))}
    </AbsoluteFill>
  );
}
