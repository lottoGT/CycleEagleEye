import React from 'react';
import {
  AbsoluteFill,
  Composition,
  Img,
  getInputProps,
  Sequence,
  registerRoot,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from 'remotion';
import { Desktop, Subtitles, lime, ink, ice, clamp, type Rect } from '../common/Desktop.js';
import type { Shot } from '../common/narration.js';
import { Guide } from './Cards.js';
import { Phone, type PhoneCut } from '../common/Phone.js';

const labels = [
  '補給車教學',
  '發送補給車邀請',
  '設定背景定位',
  '分享位置',
  '大地圖與圖層',
  '沿線情報',
  '誰看得到補給車？',
  '活動結束',
];
const hints = [
  '主辦人　×　補給車司機',
  '主辦人　/　活動頁 → 分享連結',
  '司機　/　Traccar Client',
  '司機　/　休息時可以下線',
  '地圖 © OpenStreetMap 貢獻者',
  '地圖 © OpenStreetMap 貢獻者',
  'EOX • CC BY 4.0　/　© OpenStreetMap 貢獻者',
  '關閉追蹤，安全返家',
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
  const mobile = (...cuts: PhoneCut[]) => (
    <Phone width={412} height={860} cut={cuts.filter((x) => x[0] <= t).at(-1)!} t={t} />
  );
  switch (id) {
    case 'S01':
      return <Guide t={t} />;
    case 'S02':
      return view(
        [0, 'empty', 427, 399, 2.75, [135, 400, 584, 81]],
        [at(0, 0.56), typing('name', 5, at(0, 0.56), at(1, 0.31)), 427, 422, 2.9, [135, 444, 488, 36]],
        [at(1, 0.35), 'add', 427, 422, 2.9, [631, 444, 88, 36]],
        [at(1, 0.8), 'linked', 427, 422, 2.9, [135, 436, 584, 36]],
        [at(2, 0.6), 'linked', 427, 422, 2.9, [590, 436, 129, 36]],
        [c(3), 'linked', 427, 422, 2.9, [135, 478, 104, 30]],
        [c(4), 'online', 427, 422, 2.9, [196, 405, 284, 24]],
      );
    case 'S03':
      return mobile(
        [0, 'offline', '開啟補給車專屬連結', '免註冊，每台車用自己的連結。', 0],
        [c(1), 'offline', '進入背景定位設定', '點右上角的齒輪。', 0, [238, 10, 54, 44]],
        [c(2), 'setup', '①　下載 Traccar Client', '選擇手機系統，安裝免費 App。', 60, [80, 145, 252, 68]],
        [c(3), 'setup', '②　一鍵設定', '切換到 Traccar 後，按「確定」。', 0, [16, 78, 380, 58]],
        [at(3, 0.49), 'setup', '③　開啟持續追蹤', '允許背景定位。圖中為頁內示意。', 269, [24, 338, 361, 99]],
        [at(4, 0.58), 'done', '回到補給車頁', '準備好再開始分享。', 677, [16, 792, 380, 58]],
      );
    case 'S04':
      return mobile(
        [0, 'start', '準備出發', '灰色橫幅表示已下線。', 0],
        [c(1), 'start', '開始分享', '先確認 Traccar 正在持續追蹤。', 0, [301, 8, 99, 48]],
        [at(1, 0.8), 'sharing', '確認最近一次回報', '橫幅變綠，車手就能看到你。', 0, [6, 6, 192, 50]],
        [c(3), 'sharing', '休息或先離開', '按「停止分享」就會立刻下線。', 0, [301, 8, 99, 48]],
        [at(4, 0.52), 'stopped', '已下線', '要繼續跟隊，再按「開始分享」。', 0, [6, 6, 196, 53]],
      );
    case 'S05':
      return mobile(
        [0, 'map', '看全部　/　全螢幕', '南澳示範路段　/　藍線是活動路線。', 0, [258, 74, 144, 39]],
        [c(1), 'map', '白點是我，彩色點是車友', '按「看全部」，讓路線和車隊回到畫面。', 295],
        [c(2), 'shop', '開啟超商圖層', '查看沿線便利商店。', 638, [10, 738, 71, 39]],
        [at(2, 0.2), 'shop', '沿線超商', '綠色與紅色標籤顯示不同超商品牌。', 343, [152, 405, 107, 63]],
        [at(2, 0.35), 'fuel', '加上加油站', '圖層可以疊加。', 638, [87, 738, 85, 39]],
        [at(2, 0.50), 'fuel', '沿線加油站', '藍色標籤是中油加油站。', 359, [102, 441, 52, 42]],
        [at(2, 0.72), 'cameras', '開啟 CCTV', '點選地圖上的攝影機。', 638, [178, 738, 81, 39]],
        [c(3), 'cameras', '點選攝影機', '選擇想查看的路段。', 337, [210, 395, 57, 51]],
        [at(3, 0.36), 'camera', '路口即時畫面', '公路攝影機　/　錄製當下畫面', 593],
      );
    case 'S06':
      return mobile(
        [0, 'pull', '向上拉開情報欄', '拖動分頁上方的短橫線，調整高度。', 677, [5, 805, 402, 51], [206, 810]],
        [at(0, 0.62), 'riders', '五個情報分頁', '車手、聊天、CCTV、天氣／風、路況。', 219, [5, 256, 402, 52]],
        [c(2), 'riders', '①　車手', '看直線距離和方向，最近的排在最上方。', 249, [7, 260, 70, 45]],
        [at(2, 0.5), 'riders', '①　車手', '尚未回報位置的車手會排在最後。', 357],
        [c(3), 'message0', '②　聊天', '停好車再輸入訊息。', 243, [87, 260, 76, 45]],
        [
          at(3, 0.19),
          typing('message', 8, at(3, 0.19), at(3, 0.54)),
          '②　聊天',
          '輸入集合地點後，按右下角送出。',
          677,
          [355, 805, 43, 38],
        ],
        [at(3, 0.57), 'chat', '②　聊天', '藍底訊息代表補給車。', 677, [22, 764, 362, 24]],
        [c(4), 'cctv', '③　CCTV', '查看沿線攝影機，點「即時放大」看細節。', 250, [166, 260, 77, 45]],
        [at(4, 0.4), 'cctv', '③　CCTV', '查看路口車流與路面狀況。', 382],
        [c(5), 'wind', '④　天氣／風', '沿線預報包含風向和風速。', 253, [249, 260, 84, 45]],
        [at(5, 0.24), 'wind', '④　天氣／風', '出發前確認氣溫、降雨和風向。', 450],
        [at(5, 0.52), 'traffic', '⑤　路況', '查看即時車流和道路管制。', 252, [333, 260, 74, 45]],
      );
    case 'S07':
      return <Compare step={t < at(1, 0.52) ? 0 : t < c(2) ? 1 : t < c(3) ? 2 : 3} />;
    case 'S08':
      if (t >= c(2)) return <Guide t={t - c(2)} outro next={t >= c(4)} />;
      return mobile(
        [0, 'last', '活動結束前', '綠色橫幅顯示最近一次回報。', 0],
        [at(0, 0.42), 'end', '活動已結束', '回到 Traccar，關掉持續追蹤。', 0, [6, 6, 399, 51]],
      );
    default:
      throw Error(id);
  }
}
function Scene({ shot, i }: { shot: Shot; i: number }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const t = frame / fps;
  const cue = shot.cues.filter((c) => c.startMs <= t * 1000 + 80).at(-1) ?? shot.cues[0]!;
  const hint = hints[i];
  return (
    <AbsoluteFill style={{ background: ink, color: 'white', fontFamily: '"PingFang TC", Arial, sans-serif' }}>
      <div style={{ display: 'flex', alignItems: 'center', height: 112, padding: '0 62px', gap: 32 }}>
        <div style={{ fontSize: 36, fontWeight: 800, color: lime }}>CycleEagleEye　/　V6</div>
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
          width: (100 * (i + t / shot.seconds)) / 8 + '%',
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
    id="V6-Support"
    component={Movie}
    width={1920}
    height={1080}
    fps={30}
    durationInFrames={3780}
    defaultProps={{ shots: [] as Shot[] }}
    calculateMetadata={({ props }) => ({
      durationInFrames: 30 * props.shots.reduce((a, s) => a + s.seconds, 0),
    })}
  />
));

function Compare({ step }: { step: number }) {
  const karoo = getInputProps<{ karoo?: boolean }>().karoo;
  const cells = [
    ['觀戰室', '3D 地圖', 'wide', 2.15, -735, -609],
    ['車手手機', '2D 與 3D', 'phone', 2.2, -352, -808],
    ['Karoo', '原生地圖', '', 0, 0, 0],
    ['Garmin', '聊天室通知', '', 0, 0, 0],
  ] as const;
  return (
    <AbsoluteFill
      style={{
        display: 'grid',
        gridTemplateColumns: '1fr 1fr',
        gridTemplateRows: '1fr 1fr',
        gap: 22,
        padding: '8px 64px 20px',
        background: '#102f3b',
      }}
    >
      {cells.map(([title, sub, file, z, x, y], i) => (
        <div
          key={title}
          style={{
            display: 'flex',
            alignItems: 'center',
            overflow: 'hidden',
            background: '#1a4351',
            borderRadius: 26,
            border: '6px solid ' + (step === i ? lime : '#30606a'),
          }}
        >
          <div style={{ width: 327, paddingLeft: 30 }}>
            <div style={{ fontSize: 56, fontWeight: 800, color: step === i ? lime : 'white' }}>{title}</div>
            <div style={{ fontSize: 37, color: ice, marginTop: 12 }}>{sub}</div>
          </div>
          <div
            style={{
              position: 'relative',
              overflow: 'hidden',
              flex: 1,
              height: '100%',
              background: '#0a2531',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              textAlign: 'center',
              fontSize: 43,
              lineHeight: 1.5,
            }}
          >
            {file ? (
              <Img
                src={staticFile(file + '.png')}
                style={{ position: 'absolute', width: (i === 0 ? 1280 : 412) * z, left: x, top: y }}
              />
            ) : i === 2 && karoo ? (
              <Img src={staticFile('karoo.png')} style={{ height: '100%' }} />
            ) : i === 2 ? (
              <div
                style={{ border: '3px dashed #84a9b6', padding: '30px 42px', borderRadius: 16, color: ice }}
              >
                待補實機畫面
              </div>
            ) : (
              <div>
                地圖看不到補給車
                <br />
                <b style={{ color: lime }}>請留意聊天室</b>
              </div>
            )}
          </div>
        </div>
      ))}
    </AbsoluteFill>
  );
}
