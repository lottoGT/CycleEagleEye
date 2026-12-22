import React from 'react';
import {
  AbsoluteFill,
  Composition,
  Img,
  Sequence,
  registerRoot,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from 'remotion';
import { Desktop, Pointer, Subtitles, clamp, ice, ink, lime, type Rect } from '../common/Desktop.js';
import {
  FinderAndLicense,
  IntroCard,
  PhoneBezel,
  SeriesOutro,
  StyleCompare,
  WaitingMapCard,
  coral,
  rise,
} from './Cards.js';
import { shots, total, type Subtitles as V7Subtitles, type V7ShotMeta } from './plan.js';

const labels = [
  '完騎紀念影片',
  '兩種風格差在哪',
  '開箱即用與設定頁',
  '上傳沿途照片',
  '主辦人產生公版與個人版',
  '公用地圖忙碌自動重試',
  '車友照片版與下載分享',
  '檔案整理與授權提醒',
  '全系列教學總覽',
];

const hints = [
  '3D 地圖版 ・ 手繪版',
  '示範活動實產片段',
  '內建套件 ・ 離線地圖 ・ 外接硬碟',
  '單張上限 3 MB ・ 自動定位',
  '活動頁或回顧頁一鍵產生',
  '背景自動重試，免重按',
  '不重算 3D，合成超快',
  '自動分類 ・ 無 Google 圖磚',
  'V1 – V7 全系列開源',
];

function CalloutBadge({
  text,
  tone = 'lime',
  style,
}: {
  text: string;
  tone?: 'lime' | 'amber' | 'dark';
  style?: React.CSSProperties;
}) {
  const bg = tone === 'lime' ? lime : tone === 'amber' ? '#ffd580' : '#0b2530ee';
  const color = tone === 'dark' ? 'white' : ink;
  return (
    <div
      style={{
        position: 'absolute',
        padding: '12px 26px',
        borderRadius: 18,
        fontSize: 34,
        fontWeight: 850,
        background: bg,
        color,
        border: tone === 'dark' ? `3px solid ${lime}` : '3px solid #081d2722',
        boxShadow: '0 10px 28px #0006',
        ...style,
      }}
    >
      {text}
    </div>
  );
}

/** Mobile phone screen (390×844 logical CSS px) with exact highlight box & tap pointer. */
function MobileScreen({
  file,
  width,
  height,
  focus,
  age = 0,
  active = false,
  label,
  children,
}: {
  file: string;
  width: number;
  height: number;
  focus?: Rect;
  age?: number;
  active?: boolean;
  label?: string;
  children?: React.ReactNode;
}) {
  const innerW = width - 28;
  const innerH = height - 28;
  const sx = innerW / 390;
  const sy = innerH / 844;
  return (
    <PhoneBezel width={width} height={height} active={active} label={label}>
      <Img src={staticFile(file)} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
      {focus ? (
        <div
          style={{
            position: 'absolute',
            left: focus[0] * sx - 5,
            top: focus[1] * sy - 5,
            width: focus[2] * sx + 10,
            height: focus[3] * sy + 10,
            borderRadius: 12,
            border: `5px solid ${coral}`,
            boxShadow: '0 0 0 3px #fffb',
            opacity: rise(age, 0.25),
          }}
        />
      ) : null}
      {focus ? (
        <Pointer x={(focus[0] + focus[2] * 0.85) * sx} y={(focus[1] + focus[3] * 0.78) * sy} age={age} />
      ) : null}
      {children}
    </PhoneBezel>
  );
}

/** S04: Split-screen rider mobile photo upload + host desktop photo & Leaflet map pin modal. */
function PhotoUploadScene({ t, pinAt }: { t: number; pinAt: number }) {
  const showPicker = t >= pinAt - 0.15;
  const age = showPicker ? t - (pinAt - 0.15) : t;

  return (
    <AbsoluteFill style={{ background: 'linear-gradient(125deg,#0f3542,#071c26)', padding: '18px 48px' }}>
      <div style={{ display: 'flex', gap: 38, height: '100%', alignItems: 'center' }}>
        {/* Left: Rider mobile live ride photo section */}
        <MobileScreen
          file="s04-rider-photos.png"
          width={334}
          height={628}
          label="📱 車手騎乘頁"
          active={!showPicker}
          focus={!showPicker ? [38, 130, 118, 36] : undefined}
          age={t - 0.4}
        />

        {/* Right: Host desktop photo panel -> LocationPickerModal */}
        <div
          style={{
            flex: 1,
            height: 676,
            borderRadius: 26,
            overflow: 'hidden',
            position: 'relative',
            border: `4px solid ${showPicker ? lime : '#3a6472'}`,
            boxShadow: '0 20px 50px #0008',
            background: '#faf6ef',
          }}
        >
          {!showPicker ? (
            <Img
              src={staticFile('s04-host-photos.png')}
              style={{
                position: 'absolute',
                width: 1280 * 1.92,
                height: 880 * 1.92,
                left: -175,
                top: -270,
              }}
            />
          ) : (
            <>
              <Img
                src={staticFile('s04-host-picker.png')}
                style={{
                  position: 'absolute',
                  width: 1280 * 1.48,
                  height: 880 * 1.48,
                  left: -255,
                  top: -158,
                }}
              />
              <Pointer x={695} y={532} age={age} />
            </>
          )}

          <CalloutBadge
            text={showPicker ? '📍 自動帶入 GPS 或地圖點選定位' : '🖥 主辦人活動頁・單張上限 3 MB'}
            tone={showPicker ? 'lime' : 'dark'}
            style={{ top: 20, right: 22 }}
          />
          {showPicker ? (
            <div
              style={{
                position: 'absolute',
                right: 18,
                bottom: 14,
                background: '#081d27dd',
                color: ice,
                padding: '6px 16px',
                borderRadius: 10,
                fontSize: 32,
              }}
            >
              © OpenStreetMap contributors
            </div>
          ) : null}
        </div>
      </div>
    </AbsoluteFill>
  );
}

/** S07: Rider mobile RecapVideoCard (Make My Photo Edition -> Share sheet) + Spectator download card. */
function RiderPhotoEditionScene({
  t,
  makeAt,
  fastAt,
  shareAt,
}: {
  t: number;
  makeAt: number;
  fastAt: number;
  shareAt: number;
}) {
  const step = t < makeAt ? 0 : t < shareAt ? 1 : 2;
  const showShareSheet = t >= shareAt + 0.55;
  const sheetRise = showShareSheet ? rise(t - (shareAt + 0.55), 0.35) : 0;

  const focus: Rect =
    step === 0 ? [51, 426, 75, 30] : step === 1 ? [51, 543, 115, 30] : [174, 505, 115, 30];
  const age = step === 0 ? t - 0.3 : step === 1 ? t - makeAt : t - shareAt;

  const steps = [
    ['01', '下載公版', '公版完成後，車友與親友都能直接下載'],
    ['02', '產生我的照片版', '穿插自己的照片停格・不重算 3D 超快就好！'],
    ['03', '分享／存到相簿', '一鍵開啟系統分享選單，存相簿發限動'],
  ] as const;

  return (
    <AbsoluteFill style={{ background: 'linear-gradient(125deg,#0f3542,#071c26)', padding: '18px 54px' }}>
      <div style={{ display: 'flex', gap: 46, height: '100%', alignItems: 'center' }}>
        {/* Left: Mobile phone with live rider recap screen */}
        <MobileScreen
          file={step === 2 ? 's07-rider-photo-done.png' : 's07-rider-photo-cta.png'}
          width={344}
          height={688}
          active
          focus={showShareSheet ? undefined : focus}
          age={age}
        >
          {showShareSheet ? (
            <div
              style={{
                position: 'absolute',
                left: 0,
                right: 0,
                bottom: 0,
                background: '#f4f6f8',
                color: '#10242e',
                borderTopLeftRadius: 22,
                borderTopRightRadius: 22,
                padding: '14px 16px 18px',
                boxShadow: '0 -12px 32px #0008',
                transform: `translateY(${(1 - sheetRise) * 240}px)`,
              }}
            >
              <div
                style={{
                  width: 44,
                  height: 5,
                  borderRadius: 99,
                  background: '#bcc7cf',
                  margin: '0 auto 12px',
                }}
              />
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
                <Img
                  src={staticFile('photo-coast.jpg')}
                  style={{ width: 46, height: 46, borderRadius: 10, objectFit: 'cover' }}
                />
                <div>
                  <div style={{ fontSize: 16, fontWeight: 800 }}>週六晨騎示範團-照片版.mp4</div>
                  <div style={{ fontSize: 13, color: '#586d78' }}>19.6 MB・系統分享選單（示意）</div>
                </div>
              </div>
              <div style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
                {['AirDrop', 'LINE', 'IG 限動'].map((app) => (
                  <div
                    key={app}
                    style={{
                      flex: 1,
                      background: 'white',
                      borderRadius: 12,
                      padding: '10px 4px',
                      textAlign: 'center',
                      fontSize: 14,
                      fontWeight: 800,
                      border: '1px solid #d7e2e8',
                    }}
                  >
                    {app}
                  </div>
                ))}
              </div>
              <div
                style={{
                  background: '#c93c0f',
                  color: 'white',
                  borderRadius: 12,
                  padding: '11px 14px',
                  textAlign: 'center',
                  fontSize: 16,
                  fontWeight: 850,
                }}
              >
                ⬇ 儲存影片到相簿
              </div>
            </div>
          ) : null}
        </MobileScreen>

        {/* Right: 3-step cards + spectator download preview */}
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 22 }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            {steps.map(([num, title, desc], i) => {
              const active = i === step;
              const highlightFast = i === 1 && t >= fastAt - 0.15 && step === 1;
              return (
                <div
                  key={num}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 24,
                    padding: '20px 28px',
                    borderRadius: 22,
                    background: active ? '#154454' : '#0f2d38',
                    border: `4px solid ${highlightFast ? '#ff9922' : active ? lime : '#294f5c'}`,
                    boxShadow: active ? '0 0 24px #c2fa5533' : 'none',
                  }}
                >
                  <div
                    style={{
                      fontSize: 40,
                      fontWeight: 900,
                      color: active ? ink : lime,
                      background: active ? lime : '#0b222c',
                      width: 72,
                      height: 72,
                      borderRadius: 18,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0,
                    }}
                  >
                    {num}
                  </div>
                  <div>
                    <div style={{ fontSize: 42, fontWeight: 900, color: active ? lime : 'white' }}>{title}</div>
                    <div style={{ fontSize: 33, color: ice, marginTop: 4, fontWeight: 550 }}>{desc}</div>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Bottom-right: Spectator recap download callout + actual spectator screenshot */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 24,
              background: '#113340',
              borderRadius: 22,
              padding: '16px 24px',
              border: '3px solid #315e6d',
            }}
          >
            <div
              style={{
                width: 112,
                height: 150,
                borderRadius: 14,
                overflow: 'hidden',
                border: '3px solid #6b8d98',
                flexShrink: 0,
              }}
            >
              <Img
                src={staticFile('s07-spectator-recap.png')}
                style={{ width: '100%', height: '100%', objectFit: 'cover', objectPosition: 'bottom' }}
              />
            </div>
            <div>
              <div style={{ fontSize: 36, fontWeight: 850, color: '#8ef0c5' }}>👀 親友也能下載公版</div>
              <div style={{ fontSize: 32, color: ice, marginTop: 6, lineHeight: 1.4 }}>
                親友打開觀戰回顧頁，不用登入也能直接下載手繪版或 3D 地圖版公版。
              </div>
            </div>
          </div>
        </div>
      </div>
    </AbsoluteFill>
  );
}

function Content({ shot, cues, t }: { shot: V7ShotMeta; cues: V7Subtitles[string]['zh']; t: number }) {
  const c = (i: number) => (cues[i] ? cues[i]!.startMs / 1000 : 0);
  const at = (i: number, f: number) => {
    const cue = cues[i];
    if (!cue) return 0;
    return (cue.startMs + f * (cue.endMs - cue.startMs)) / 1000;
  };
  const playbackRate = Math.min(1, shot.baseSeconds / shot.seconds);

  type Cut = [number, string, number, number, number, Rect?, [number, number]?];
  const view = (...cuts: Cut[]) => {
    const [start, file, x, y, z, rect, point] = cuts.filter((a) => a[0] <= t).at(-1) ?? cuts[0]!;
    return <Desktop file={file} center={[x, y]} zoom={z} focus={rect} point={point} age={t - start} />;
  };

  switch (shot.id) {
    case 'S01':
      return <IntroCard t={t} playbackRate={playbackRate} />;
    case 'S02':
      return <StyleCompare t={t} cuteStart={c(2)} photoStart={c(3)} playbackRate={playbackRate} />;
    case 'S03': {
      const storagePhase = t >= c(2) && t < c(4);
      const osmPhase = t >= c(4);
      return (
        <AbsoluteFill>
          {view(
            [0, 's03-pack', 500, 325, 1.98, [135, 226, 730, 203]],
            [c(2), 's03-storage', 500, 665, 1.9, [752, 706, 116, 44]],
            [c(3), 's03-picked', 500, 665, 1.9, [135, 711, 730, 36]],
            [c(4), 's03-osm', 500, 445, 1.98, [135, 359, 730, 163]],
          )}
          <CalloutBadge
            text={
              osmPhase
                ? '🗺 離線台灣地圖（約 150 MB）長途免等公用站'
                : storagePhase
                  ? '💾 選擇資料夾存到外接硬碟（示意）'
                  : '✅ Mac 安裝包開箱即用・Remotion 3 人以下免費'
            }
            tone={storagePhase ? 'amber' : 'lime'}
            style={{ top: 24, right: 32 }}
          />
        </AbsoluteFill>
      );
    }
    case 'S04':
      return <PhotoUploadScene t={t} pinAt={c(2)} />;
    case 'S05': {
      const personalPhase = t >= c(2) && t < c(3);
      const leavePhase = t >= c(3);
      return (
        <AbsoluteFill>
          {view(
            [0, 's05-host-panel-idle', 440, 480, 2.08, [459, 422, 262, 38]],
            [at(1, 0.45), 's05-host-panel-running', 430, 440, 2.02, [135, 328, 584, 224]],
            [c(2), 's05-host-recap-personal', 640, 560, 1.48, [27, 395, 1226, 394]],
            [c(3), 's05-host-recap-card', 640, 595, 1.48, [27, 505, 1226, 284]],
          )}
          <CalloutBadge
            text={
              leavePhase
                ? '⏳ 背景錄製中，可先離開頁面跑完再下載'
                : personalPhase
                  ? '👤 回顧頁可為單一車手產生個人版'
                  : '🎬 活動頁一鍵產生「手繪版」與「3D 地圖版」公版'
            }
            tone={leavePhase ? 'amber' : 'lime'}
            style={{ top: 24, right: 32 }}
          />
        </AbsoluteFill>
      );
    }
    case 'S06':
      return <WaitingMapCard t={t} statusAt={c(1)} retryAt={c(2)} />;
    case 'S07':
      return <RiderPhotoEditionScene t={t} makeAt={c(1)} fastAt={c(3)} shareAt={c(4)} />;
    case 'S08':
      return <FinderAndLicense t={t} licenseAt={c(2)} />;
    case 'S09':
      return <SeriesOutro t={t} openSourceAt={c(1)} wishAt={c(3)} />;
    default:
      throw Error(`Unknown V7 shot: ${shot.id}`);
  }
}

function Scene({ shot, i, subs }: { shot: V7ShotMeta; i: number; subs: V7Subtitles }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const t = frame / fps;
  const pair = subs[shot.id]!;
  const found = pair.zh.findIndex((c) => t * 1000 < c.endMs);
  const idx = found >= 0 ? found : pair.zh.length - 1;
  const cue = {
    ...pair.zh[idx]!,
    en: pair.en[idx]?.text ?? '',
  };

  return (
    <AbsoluteFill style={{ background: ink, color: 'white', fontFamily: '"PingFang TC", Arial, sans-serif' }}>
      <div style={{ display: 'flex', alignItems: 'center', height: 112, padding: '0 62px', gap: 32 }}>
        <div style={{ fontSize: 36, fontWeight: 800, color: lime }}>CycleEagleEye　/　V7</div>
        <div style={{ fontSize: 48, fontWeight: 800 }}>{labels[i]}</div>
        <div style={{ marginLeft: 'auto', color: ice, fontSize: 34, fontWeight: 600 }}>
          {hints[i]}　｜　{shot.id} / 09
        </div>
      </div>

      <AbsoluteFill style={{ top: 112, height: 730, overflow: 'hidden' }}>
        <Content shot={shot} cues={pair.zh} t={t} />
      </AbsoluteFill>

      <Subtitles cue={cue} />

      <div
        style={{
          position: 'absolute',
          bottom: 0,
          height: 8,
          background: lime,
          width: `${clamp((shot.start + t) / total) * 100}%`,
        }}
      />
    </AbsoluteFill>
  );
}

function Movie({ subs }: { subs: V7Subtitles }) {
  const { fps } = useVideoConfig();
  return (
    <AbsoluteFill>
      {shots.map((shot, i) => (
        <Sequence
          key={shot.id}
          name={shot.id}
          from={Math.round(fps * shot.start)}
          durationInFrames={Math.round(fps * shot.seconds)}
        >
          <Scene shot={shot} i={i} subs={subs} />
        </Sequence>
      ))}
    </AbsoluteFill>
  );
}

registerRoot(() => (
  <Composition
    id="V7-RecapVideo"
    component={Movie}
    width={1920}
    height={1080}
    fps={30}
    durationInFrames={Math.round(total * 30)}
    defaultProps={{ subs: {} as V7Subtitles }}
  />
));
