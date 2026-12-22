import React from 'react';
import {
  AbsoluteFill,
  Composition,
  Sequence,
  getInputProps,
  registerRoot,
  useCurrentFrame,
  useVideoConfig,
} from 'remotion';
import { Subtitles, ice, ink, lime } from '../common/Desktop.js';
import type { Shot } from '../common/narration.js';
import { Phone, type PhoneCut } from '../common/Phone.js';
import {
  ChapterOneCard,
  ChapterTwoCard,
  GarminRideCard,
  GarminSetupCard,
  IntroCard,
  KarooRideCard,
  KarooSetupCard,
  OutroCard,
  type V5DeviceFlags,
} from './Cards.js';

const labels = [
  '參加者連線教學',
  '加入與住家隱私區',
  '第 1 章　為什麼用車錶',
  'Karoo 安裝與配對',
  'Karoo 騎乘畫面',
  'Garmin 安裝與配對',
  'Garmin 整頁儀表板',
  '第 2 章　Traccar 設定',
  '確認回報與手機騎乘頁',
  '安全提醒與回顧',
];

const hints = [
  '第 1 章 車錶　｜　第 2 章 Traccar',
  '示範車手：小光　/　大稻埕碼頭（示範地標）',
  'Karoo 3　/　Garmin Edge',
  '首次連 Wi-Fi 自動裝　/　配對碼 482915（示意）',
  '上方 1/4 儀表板＋下方原生地圖',
  'Connect IQ 商店 Beta 送審中',
  'Edge 1040 模擬器畫面　/　1 格整頁',
  '手機網頁定位已停用 → 免費 Traccar Client',
  '地圖 © OpenStreetMap 貢獻者',
  '開騎前 30 分鐘開啟・時間到自動停',
];

function Content({ shot, t, flags }: { shot: Shot; t: number; flags: V5DeviceFlags }) {
  const { id, cues } = shot;
  const c = (i: number) => cues[Math.min(i, cues.length - 1)]!.startMs / 1000;
  const at = (i: number, f: number) => {
    const cue = cues[Math.min(i, cues.length - 1)]!;
    return cue.startMs / 1000 + f * ((cue.endMs - cue.startMs) / 1000);
  };
  const mobile = (...cuts: PhoneCut[]) => (
    <Phone width={412} height={860} cut={cuts.filter((x) => x[0] <= t).at(-1) ?? cuts[0]!} t={t} />
  );

  switch (id) {
    case 'S01':
      return <IntroCard t={t} highlightSecond={t >= c(3)} />;
    case 'S02':
      return mobile(
        [0, 'join-top', '開啟主辦人的車手邀請連結', '確認活動時間、集合地與路線，填入你的名字。', 200, [31, 308, 350, 44]],
        [c(1), 'join-name', '填名字與取回密碼', '請不要用你平常的密碼，換手機取回身分用。', 345, [31, 408, 350, 44]],
        [c(2), 'join-share', '設定公開心率／功率', '關閉後只有你自己看得到，騎乘中隨時可改。', 355, [31, 372, 350, 148]],
        [c(3), 'join-agree', '勾選同意條款', '點「下一步：設定位置隱私」。', 677, [16, 772, 380, 48]],
        [at(3, 0.52), 'privacy-map', '設定住家／出發地隱私區', '預設半徑 500 公尺（圖中以大稻埕碼頭示範）。', 300, [144, 330, 124, 124]],
        [c(4), 'privacy-done', '完成加入', '在家先開定位也不會曝光住址！', 500, [16, 583, 380, 48]],
      );
    case 'S03':
      return <ChapterOneCard t={t} step={t < c(3) ? 0 : t < c(4) ? 1 : 2} />;
    case 'S04':
      return <KarooSetupCard t={t} step={t < c(3) ? 0 : t < c(4) ? 1 : 2} hasRealPair={flags.karooPair} />;
    case 'S05':
      return <KarooRideCard step={t < c(2) ? 0 : t < c(3) ? 1 : 2} flags={flags} />;
    case 'S06':
      return <GarminSetupCard step={t < c(2) ? 0 : t < c(3) ? 1 : 2} />;
    case 'S07':
      return (
        <GarminRideCard
          step={t < c(4) ? 0 : t < c(5) ? 1 : t < c(7) ? 2 : 3}
          dark={t >= c(3) && t < c(4)}
        />
      );
    case 'S08':
      if (t < c(3)) return <ChapterTwoCard t={t} />;
      return mobile(
        [c(3), 'traccar-top', '開啟 Traccar 設定引導頁', '三步驟就能完成背景定位設定。', 0, [16, 78, 380, 58]],
        [c(4), 'traccar-top', '①　下載 Traccar Client', '點選 iPhone 或 Android 安裝免費 App。', 75, [80, 145, 252, 68]],
        [c(5), 'traccar-top', '②　按「一鍵設定」再按確定', '自動帶入伺服器網址與裝置識別碼。', 0, [16, 78, 380, 58]],
        [c(6), 'traccar-top', '③　打開「持續追蹤」並允許定位', '關螢幕也會在背景穩定回報。', 295, [24, 345, 361, 95]],
        [at(6, 0.56), 'traccar-steps', '設定不成功？看詳細說明', '手動設定、QR code 與背景權限教學收在這裡。', 510, [17, 575, 378, 54]],
      );
    case 'S09':
      return mobile(
        [0, 'traccar-ok', '確認收到測試位置', '看到綠框「✅ 定位成功，已記錄裝置」就搞定！', 405, [16, 455, 380, 83]],
        [at(0, 0.72), 'traccar-done', '回到騎乘頁', '按底部按鈕前往即時騎乘頁。', 677, [16, 792, 380, 58]],
        [c(1), 'ride-chat', '騎乘頁即時地圖', '隨時查看路線上的車友與 🚐 補給車位置。', 385, [162, 442, 88, 86]],
        [c(3), 'ride-chat', '四色聊天室與沿線攝影機', '主辦人、補給車、車友、親友一眼分辨。', 595, [10, 634, 392, 108]],
        [c(4), 'ride-chat', '騎乘中一鍵快速回覆', '時速超過 3 公里鎖定打字，按快速按鈕更安全！', 677, [8, 742, 396, 110]],
      );
    case 'S10':
      return <OutroCard t={t} step={t < c(2) ? 0 : t < c(3) ? 1 : 2} />;
    default:
      throw Error(id);
  }
}

function Scene({ shot, i, flags }: { shot: Shot; i: number; flags: V5DeviceFlags }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const t = frame / fps;
  const cue = shot.cues.filter((c) => c.startMs <= t * 1000 + 80).at(-1) ?? shot.cues[0]!;
  return (
    <AbsoluteFill style={{ background: ink, color: 'white', fontFamily: '"PingFang TC", Arial, sans-serif' }}>
      <div style={{ display: 'flex', alignItems: 'center', height: 112, padding: '0 62px', gap: 32 }}>
        <div style={{ fontSize: 36, fontWeight: 800, color: lime }}>CycleEagleEye　/　V5</div>
        <div style={{ fontSize: 48, fontWeight: 800 }}>{labels[i]}</div>
        <div style={{ marginLeft: 'auto', color: ice, fontSize: 34 }}>{hints[i]}</div>
      </div>
      <AbsoluteFill style={{ top: 112, height: 730, overflow: 'hidden' }}>
        <Content shot={shot} t={t} flags={flags} />
      </AbsoluteFill>
      <Subtitles cue={cue} />
      <div
        style={{
          position: 'absolute',
          bottom: 0,
          height: 8,
          background: lime,
          width: (100 * (i + t / shot.seconds)) / 10 + '%',
        }}
      />
    </AbsoluteFill>
  );
}

type Props = {
  shots: Shot[];
  karooPair?: boolean;
  karooMap?: boolean;
  karooChat?: boolean;
};

function Movie({ shots }: Props) {
  const { fps } = useVideoConfig();
  const input = getInputProps<Props>();
  const flags: V5DeviceFlags = {
    karooPair: Boolean(input.karooPair),
    karooMap: Boolean(input.karooMap),
    karooChat: Boolean(input.karooChat),
  };
  return (
    <AbsoluteFill>
      {shots.map((shot, i) => (
        <Sequence
          key={shot.id}
          name={shot.id}
          from={Math.round(fps * shots.slice(0, i).reduce((a, s) => a + s.seconds, 0))}
          durationInFrames={Math.round(fps * shot.seconds)}
        >
          <Scene shot={shot} i={i} flags={flags} />
        </Sequence>
      ))}
    </AbsoluteFill>
  );
}

registerRoot(() => (
  <Composition
    id="V5-RiderConnect"
    component={Movie}
    width={1920}
    height={1080}
    fps={30}
    durationInFrames={4560}
    defaultProps={{ shots: [] as Shot[] }}
    calculateMetadata={({ props }) => ({
      durationInFrames: Math.round(30 * props.shots.reduce((a, s) => a + s.seconds, 0)),
    })}
  />
));
