import React from 'react';
import {
  AbsoluteFill,
  Composition,
  OffthreadVideo,
  Img,
  Sequence,
  registerRoot,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from 'remotion';
import { Desktop, Subtitles, lime, ink, ice, clamp, type Rect } from '../common/Desktop.js';
import type { Shot } from '../common/narration.js';
import { Compare, Guide, Strava } from './Cards.js';

const labels = [
  '主辦人教學',
  '登入主辦人後台',
  '準備路線',
  '畫一條路線',
  '匯入既有路線',
  '出發前檢查',
  '建立活動',
  '分享連結',
  '確認對外開放',
  '活動當天',
  '接下來看什麼',
];
const hints = [
  '第一場約騎',
  '檢查三個綠燈',
  'GPX ・ TCX ・ FIT',
  '連點兩下放圖釘',
  'Strava 訂閱',
  '3D 預覽與道路管制',
  '週六晨騎示範團',
  '車手與觀戰者',
  '開放狀態示意',
  '延長、公告與回顧',
  'V5　V6　V7',
];
function Content({ shot, t }: { shot: Shot; t: number }) {
  const { id, cues } = shot;
  const c = (i: number) => cues[i]!.startMs / 1000;
  const at = (i: number, f: number) => c(i) + f * (cues[i]!.endMs / 1000 - c(i));
  const typing = (name: string, count: number, begin: number, end: number) =>
    name + Math.min(count - 1, Math.floor(count * clamp((t - begin) / (end - begin))));
  type Cut = [number, string, number, number, number, Rect?, [number, number]?];
  const view = (...cuts: Cut[]) => {
    const [start, file, x, y, z, rect, point] = cuts.filter((a) => a[0] <= t).at(-1) ?? cuts[0]!;
    return <Desktop file={file} center={[x, y]} zoom={z} focus={rect} point={point} age={t - start} />;
  };
  switch (id) {
    case 'S01':
      return <Guide outro={false} step={t < at(3, 0.3) ? 0 : t < at(3, 0.62) ? 1 : 2} />;
    case 'S02':
      return view(
        [0, 'login', 640, 440, 2.7],
        [c(1), typing('password', 12, c(1), at(1, 0.68)), 640, 440, 2.7, [485, 496, 310, 36]],
        [c(2) - 0.2, 'status', 313, 110, 3.18, [135, 148, 396, 21]],
      );
    case 'S03':
      return view(
        [0, 'nav', 298, 110, 3.18, [273, 9, 49, 33]],
        [c(1) + 0.7, 'routes', 802, 135, 2.55],
        [c(2), 'routes', 828, 108, 3.6, [972, 109, 88, 36]],
        [at(2, 0.38), 'routes', 828, 108, 3.6, [748, 109, 87, 36]],
        [c(3), 'routes', 828, 108, 3.6, [844, 109, 120, 36]],
        [shot.seconds - 1.2, 'routes', 828, 108, 3.6, [972, 109, 88, 36]],
      );
    case 'S04': {
      if (t < c(1) - 0.5) return view([0, 'routes', 828, 108, 3.6, [972, 109, 88, 36]]);
      if (t < c(3)) {
        const u = clamp((t - c(1) + 0.5) / (c(3) - c(1) + 0.5)) * 4;
        const i = Math.min(3, Math.floor(u));
        const points: [number, number][] = [
          [265, 185],
          [360, 470],
          [345, 660],
          [615, 683],
        ];
        const age = ((u - i) * (c(3) - c(1) + 0.5)) / 4;
        return (
          <Desktop
            file={age < 0.47 ? (i ? 'point' + (i - 1) : 'map') : 'point' + i}
            center={[444, Math.max(290, Math.min(583, points[i]![1]))]}
            zoom={1.58}
            point={points[i]}
            age={age}
          >
            <div
              style={{
                position: 'absolute',
                bottom: 0,
                right: 0,
                padding: '5px 16px',
                fontSize: 32,
                background: ink,
              }}
            >
              CyclOSM ・ © OpenStreetMap contributors
            </div>
          </Desktop>
        );
      }
      return view(
        [c(3), 'point3', 1010, 128, 3.05, [917, 84, 347, 51]],
        [c(4) - 0.3, 'point3', 1010, 128, 3.05, [917, 145, 96, 36]],
        [c(4) + 0.55, 'save', 640, 440, 3.1],
        [Math.min(c(4) + 2, shot.seconds - 2.5), 'named', 640, 440, 3.1, [773, 480, 57, 36]],
        [shot.seconds - 2.35, 'saved', 1010, 128, 3.05, [917, 145, 96, 36]],
      );
    }
    case 'S05':
      return <Strava step={Number(t >= at(1, 0.54))} age={t >= at(1, 0.54) ? t - at(1, 0.54) : t - 0.2} />;
    case 'S06': {
      const start = Math.max(1.5, c(1) - 0.45);
      if (t < start) return view([0, 'previewButton', 835, 156, 2.75, [925, 186, 70, 30]]);
      if (t < c(2))
        return (
          <AbsoluteFill style={{ background: '#103340' }}>
            <Sequence from={Math.round(start * 30)}>
              <OffthreadVideo src={staticFile('flight.mp4')} muted style={{ width: 1062, height: 730 }} />
            </Sequence>
            <div
              style={{
                position: 'absolute',
                left: 1110,
                top: 58,
                fontSize: 48,
                fontWeight: 750,
                lineHeight: 1.72,
              }}
            >
              <span style={{ fontSize: 54, color: lime }}>補給點・風向・CCTV</span>
              <div
                style={{
                  position: 'relative',
                  width: 713,
                  height: 314,
                  overflow: 'hidden',
                  borderRadius: 22,
                  marginTop: 16,
                }}
              >
                <Img
                  src={staticFile('layers.png')}
                  style={{ position: 'absolute', width: 3072, left: -780, top: -110 }}
                />
              </div>
              <div style={{ fontSize: 34, marginTop: 10, fontWeight: 500 }}>高度圖下方可看風向</div>
              <div style={{ fontSize: 32, color: ice, fontWeight: 400, marginTop: 20, lineHeight: 1.4 }}>
                影像　EOX Sentinel-2 cloudless 2016
                <br />
                CC BY 4.0　・　路況影像　交通部 TDX
              </div>
            </div>
          </AbsoluteFill>
        );
      return view(
        [c(2), 'alerts', 949, 520, 2.95, [765, 410, 308, 58]],
        [at(3, 0.48), 'alerts', 949, 570, 2.95, [766, 548, 378, 61]],
      );
    }
    case 'S07':
      return view(
        [0, 'newEvent', 935, 120, 2.85, [1073, 76, 87, 36]],
        [c(2) - 0.25, typing('title', 7, c(2) - 0.25, at(2, 0.18)), 480, 248, 2.5, [135, 221, 690, 36]],
        [at(2, 0.22), 'time', 480, 337, 2.5, [135, 264, 690, 36]],
        [at(2, 0.43), 'time', 480, 369, 2.5, [135, 410, 690, 60]],
        [at(2, 0.61), 'limit', 480, 441, 2.5, [135, 422, 690, 36]],
        [at(2, 0.8), 'select', 480, 435, 2.5, [135, 422, 690, 36]],
        [c(3), 'rules', 480, 438, 2.5, [135, 397, 690, 86]],
        [c(4), 'create', 596, 733, 2.7, [753, 772, 87, 36]],
        [c(4) + 2, 'share', 430, 123, 2.8, [120, 94, 233, 46]],
      );
    case 'S08':
      return view(
        [0, 'share', 427, 373, 2.6, [135, 370, 584, 71]],
        [at(0, 0.57), 'share', 427, 428, 2.6, [135, 453, 584, 70]],
        [c(1), 'share', 427, 281, 2.6, [135, 230, 391, 23]],
        [c(2), 'share', 427, 392, 2.6, [135, 324, 584, 36]],
        [at(3, 0.54), 'copy', 427, 411, 2.6, [591, 403, 49, 36]],
        [c(4), 'qr', 427, 399, 1.9, [288, 301, 278, 276]],
        [c(5), 'van', 427, 488, 2.85, [135, 400, 584, 81]],
      );
    case 'S09':
      return <Compare t={t} />;
    case 'S10':
      return view(
        [0, 'extend', 893, 120, 3.25, [770, 125, 109, 36]],
        [c(1), 'extend', 893, 120, 3.25, [887, 125, 100, 36]],
        [c(2), 'extended', 893, 120, 3.25, [676, 125, 87, 36]],
        [c(3), 'chat', 427, 486, 2.55],
        [at(3, 0.42), typing('post', 11, at(3, 0.42), at(3, 0.9)), 427, 612, 2.55, [135, 684, 584, 46]],
        [c(4), 'moderate', 427, 586, 2.65, [144, 611, 561, 33]],
        [c(5), 'moderate', 427, 586, 2.65, [614, 576, 90, 26]],
        [c(6), 'recap', 912, 118, 3.4, [915, 125, 73, 36]],
      );
    case 'S11':
      return <Guide outro step={t < at(1, 0.42) ? 0 : t < c(2) ? 1 : 2} />;
    default:
      throw Error(id);
  }
}

function Scene({ shot, i }: { shot: Shot; i: number }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const t = frame / fps;
  const cue = shot.cues.filter((c) => c.startMs <= t * 1000 + 80).at(-1) ?? shot.cues[0]!;
  const hint =
    i === 7 && t >= shot.cues[5]!.startMs / 1000
      ? '補給車教學　詳見 V6'
      : i === 5 && t >= shot.cues[2]!.startMs / 1000
        ? '台 21 線範例　｜　出發前查閱 168 最新公告'
        : hints[i];
  return (
    <AbsoluteFill style={{ background: ink, color: 'white', fontFamily: '"PingFang TC", Arial, sans-serif' }}>
      <div style={{ display: 'flex', alignItems: 'center', height: 112, padding: '0 62px', gap: 32 }}>
        <div style={{ fontSize: 36, fontWeight: 800, color: lime }}>CycleEagleEye　/　V4</div>
        <div style={{ fontSize: 48, fontWeight: 800 }}>{labels[i]}</div>
        <div style={{ marginLeft: 'auto', color: ice, fontSize: 35 }}>{hint}</div>
      </div>
      <AbsoluteFill style={{ top: 112, height: 730, overflow: 'hidden' }}>
        <Content shot={shot} t={t} />
      </AbsoluteFill>
      <Subtitles cue={cue} />
      <div
        style={{
          position: 'absolute',
          bottom: 0,
          height: 8,
          background: lime,
          width: (100 * (i + t / shot.seconds)) / 11 + '%',
        }}
      />
    </AbsoluteFill>
  );
}

type Props = { shots: Shot[] };
function Movie({ shots }: Props) {
  const { fps } = useVideoConfig();
  return (
    <AbsoluteFill>
      {shots.map((shot, i) => (
        <Sequence
          key={shot.id}
          name={shot.id}
          from={fps * shots.slice(0, i).reduce((a, s) => a + s.seconds, 0)}
          durationInFrames={fps * shot.seconds}
        >
          <Scene shot={shot} i={i} />
        </Sequence>
      ))}
    </AbsoluteFill>
  );
}
registerRoot(() => (
  <Composition
    id="V4-Host"
    component={Movie}
    width={1920}
    height={1080}
    fps={30}
    durationInFrames={5400}
    defaultProps={{ shots: [] as Shot[] }}
    calculateMetadata={({ props }) => ({
      durationInFrames: 30 * props.shots.reduce((a, s) => a + s.seconds, 0),
    })}
  />
));
