import React from 'react';
import { AbsoluteFill, Img, staticFile } from 'remotion';
import { clamp, ice, ink, lime, type Rect } from '../common/Desktop.js';

export type V5DeviceFlags = {
  karooPair: boolean;
  karooMap: boolean;
  karooChat: boolean;
};

const BG = 'linear-gradient(115deg,#103944,#0c2834)';

function TopographicBg() {
  return (
    <svg style={{ position: 'absolute', inset: 0 }} width="1920" height="730">
      {Array.from({ length: 18 }, (_, i) => (
        <path
          key={i}
          d={`M860 ${-320 + i * 24} C1330 ${-60 + i * 24} 1590 ${610 + i * 18} 2050 ${340 + i * 25}`}
          stroke="#2a5560"
          fill="none"
          strokeWidth={2}
        />
      ))}
    </svg>
  );
}

/** S01: Chapter overview card */
export function IntroCard({ t, highlightSecond }: { t: number; highlightSecond: boolean }) {
  const chapters = [
    ['⌚ 第 1 章　車錶', '最推薦・Karoo／Garmin', '90 秒彩色功率走勢圖＋即時車隊聊天'],
    ['📱 第 2 章　Traccar Client', '沒車錶一律用這個', '免費省電，關螢幕也能穩定回報'],
  ] as const;
  const goals = ['加入活動（填資料＋取回密碼）', '設好住家／出發地隱私區', '連上車錶或 Traccar 開始追蹤'];
  return (
    <AbsoluteFill style={{ padding: '44px 72px', background: BG }}>
      <TopographicBg />
      <div style={{ fontSize: 78, fontWeight: 850, position: 'relative' }}>V5 參加者：連線教學</div>
      <div style={{ display: 'flex', gap: 36, marginTop: 34, position: 'relative' }}>
        <div style={{ flex: 1.55, display: 'flex', flexDirection: 'column', gap: 26 }}>
          {chapters.map(([title, badge, desc], i) => {
            const on = Number(highlightSecond) === i;
            return (
              <div
                key={title}
                style={{
                  padding: '30px 40px',
                  borderRadius: 28,
                  background: on ? lime : '#194452',
                  color: on ? ink : 'white',
                  border: on ? '4px solid #fff8' : '3px solid #356774',
                  transform: `translateY(${(1 - clamp((t - 0.14 * i) / 0.42)) * 28}px)`,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16 }}>
                  <div style={{ fontSize: 46, fontWeight: 850, whiteSpace: 'nowrap' }}>{title}</div>
                  <div
                    style={{
                      fontSize: 32,
                      fontWeight: 700,
                      padding: '6px 18px',
                      borderRadius: 999,
                      whiteSpace: 'nowrap',
                      background: on ? '#081d2722' : '#0b2632',
                      color: on ? ink : lime,
                    }}
                  >
                    {badge}
                  </div>
                </div>
                <div style={{ fontSize: 36, marginTop: 14, color: on ? '#10313d' : ice }}>{desc}</div>
              </div>
            );
          })}
        </div>
        <div
          style={{
            flex: 0.95,
            padding: '32px 38px',
            borderRadius: 28,
            background: '#133542e8',
            border: '3px solid #356774',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'center',
            gap: 24,
          }}
        >
          <div style={{ fontSize: 40, fontWeight: 800, color: lime }}>看完你會做到</div>
          {goals.map((g, i) => (
            <div key={g} style={{ display: 'flex', alignItems: 'flex-start', gap: 18, fontSize: 35, lineHeight: 1.35 }}>
              <span
                style={{
                  minWidth: 46,
                  height: 46,
                  borderRadius: '50%',
                  background: lime,
                  color: ink,
                  fontWeight: 900,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: 30,
                }}
              >
                {i + 1}
              </span>
              <span>{g}</span>
            </div>
          ))}
        </div>
      </div>
    </AbsoluteFill>
  );
}

/** S03: Chapter 1 why bike computers are best */
export function ChapterOneCard({ t, step }: { t: number; step: number }) {
  const items = [
    ['① 90 秒功率走勢圖', '心電圖式直條，依 Coggan 7 區上色，一眼看出力節奏。', true],
    ['② 車錶即時收聊天', '訊息靜靜顯示不遮擋畫面；Karoo 還能一頁儀表板＋聊天各半。', false],
    ['③ 手機放口袋就好', '不用一直開螢幕，專心看路又省電。', false],
  ] as const;
  return (
    <AbsoluteFill style={{ padding: '44px 72px', background: BG }}>
      <TopographicBg />
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 28, position: 'relative' }}>
        <div style={{ fontSize: 42, fontWeight: 800, color: lime }}>第 1 章　車錶</div>
        <div style={{ fontSize: 70, fontWeight: 850 }}>為什麼車錶最推薦？</div>
      </div>
      <div style={{ display: 'flex', gap: 32, marginTop: 42, position: 'relative' }}>
        {items.map(([title, desc, showDash], i) => {
          const on = step === i;
          return (
            <div
              key={title}
              style={{
                flex: 1,
                height: 485,
                padding: '32px 34px',
                borderRadius: 28,
                background: on ? lime : '#194452',
                color: on ? ink : 'white',
                border: on ? '4px solid #fff9' : '3px solid #356774',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
                transform: `translateY(${(1 - clamp((t - 0.14 * i) / 0.4)) * 28}px)`,
              }}
            >
              <div>
                <div style={{ fontSize: 44, fontWeight: 850 }}>{title}</div>
                <div style={{ fontSize: 35, lineHeight: 1.42, marginTop: 18, color: on ? '#10313d' : ice }}>
                  {desc}
                </div>
              </div>
              {showDash ? (
                <div
                  style={{
                    borderRadius: 16,
                    overflow: 'hidden',
                    border: '3px solid #0b222c',
                    background: 'white',
                    padding: 6,
                  }}
                >
                  <Img src={staticFile('karoo-dash.png')} style={{ width: '100%', display: 'block' }} />
                </div>
              ) : (
                <div
                  style={{
                    fontSize: 82,
                    alignSelf: 'flex-end',
                    opacity: 0.9,
                  }}
                >
                  {i === 1 ? '💬' : '🔋'}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </AbsoluteFill>
  );
}

/** S04: Karoo install + pairing + route */
export function KarooSetupCard({
  t,
  step,
  hasRealPair,
}: {
  t: number;
  step: 0 | 1 | 2;
  hasRealPair: boolean;
}) {
  // step 0: phone install button, step 1: Karoo pairing code, step 2: phone route share button
  const phoneFile = step === 2 ? 'karoo-route.png' : 'karoo-install.png';
  const focus: Rect | null =
    step === 0 ? [31, 406, 350, 48] : step === 2 ? [31, 406, 350, 48] : null;
  const scale = 650 / 860;
  return (
    <AbsoluteFill
      style={{
        background: BG,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 64,
        padding: '0 64px',
      }}
    >
      {/* Left: Phone screenshot */}
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 14 }}>
        <div
          style={{
            position: 'relative',
            borderRadius: 30,
            border: '8px solid #040f17',
            boxShadow: '0 0 0 2px #a4bbc1',
            overflow: 'hidden',
            width: 412 * scale,
            height: 650,
            boxSizing: 'content-box',
            opacity: step === 1 ? 0.65 : 1,
          }}
        >
          <Img src={staticFile(phoneFile)} style={{ width: '100%' }} />
          {focus && (
            <div
              style={{
                position: 'absolute',
                left: focus[0] * scale - 4,
                top: focus[1] * scale - 4,
                width: focus[2] * scale + 8,
                height: focus[3] * scale + 8,
                border: '6px solid #f03721',
                borderRadius: 16,
                boxShadow: '0 0 0 3px #fff9',
              }}
            />
          )}
        </div>
      </div>

      {/* Center: Step highlights */}
      <div style={{ width: 640, display: 'flex', flexDirection: 'column', gap: 22 }}>
        {[
          ['① 首次安裝（只做一次）', '點「分享到 Hammerhead 安裝」，車錶連 Wi-Fi 自動裝好。'],
          ['② 每次活動輸入配對碼', '車錶開「擴充功能 → CycleEagleEye」，輸入 6 位數配對碼 482915。'],
          ['③ 路線一鍵同步導航', '按「路線分享到 Hammerhead」，直接同步到車錶導航。'],
        ].map(([title, desc], i) => {
          const on = step === i;
          return (
            <div
              key={title}
              style={{
                padding: '24px 30px',
                borderRadius: 24,
                background: on ? lime : '#194452',
                color: on ? ink : 'white',
                border: on ? '4px solid #fff9' : '3px solid #356774',
              }}
            >
              <div style={{ fontSize: 38, fontWeight: 850 }}>{title}</div>
              <div style={{ fontSize: 32, lineHeight: 1.38, marginTop: 8, color: on ? '#10313d' : ice }}>
                {desc}
              </div>
            </div>
          );
        })}
      </div>

      {/* Right: Karoo 3 pairing screen */}
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12 }}>
        <div
          style={{
            position: 'relative',
            width: 348,
            height: 580,
            borderRadius: 34,
            border: `8px solid ${step === 1 ? lime : '#0b1820'}`,
            boxShadow: '0 10px 30px #0007',
            overflow: 'hidden',
            background: '#000',
            transform: `scale(${step === 1 ? 1.03 : 0.98})`,
          }}
        >
          <Img
            src={staticFile(hasRealPair ? 'karoo-pair.png' : 'karoo-pair-sim.png')}
            style={{ width: '100%', height: '100%', objectFit: 'cover' }}
          />
          {!hasRealPair && (
            <div
              style={{
                position: 'absolute',
                top: 208,
                left: 16,
                width: 270,
                height: 68,
                background: '#000',
                color: 'white',
                fontSize: 35,
                fontWeight: 700,
                letterSpacing: 7,
                display: 'flex',
                alignItems: 'center',
                paddingLeft: 10,
              }}
            >
              482915
            </div>
          )}
        </div>
        <div style={{ fontSize: 32, color: step === 1 ? lime : ice, fontWeight: 700 }}>
          Karoo 3・配對畫面（示意碼）
        </div>
      </div>
    </AbsoluteFill>
  );
}

/** S05: Karoo in-ride (top 1/4 dashboard + native map with support van + non-intrusive chat) */
export function KarooRideCard({
  step,
  flags,
}: {
  step: 0 | 1 | 2;
  flags: V5DeviceFlags;
}) {
  return (
    <AbsoluteFill
      style={{
        background: BG,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 56,
        padding: '0 72px',
      }}
    >
      {/* Left: Karoo 3 Map Page (1/4 dashboard + 3/4 native map) */}
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 14 }}>
        <div
          style={{
            width: 396,
            height: 644,
            borderRadius: 36,
            border: `8px solid ${step < 2 ? lime : '#356774'}`,
            background: '#0c1f28',
            overflow: 'hidden',
            display: 'flex',
            flexDirection: 'column',
            boxShadow: '0 14px 36px #0008',
          }}
        >
          {flags.karooMap ? (
            <Img src={staticFile('karoo-map.png')} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
          ) : (
            <>
              <div
                style={{
                  background: 'white',
                  padding: 4,
                  borderBottom: `5px solid ${step === 0 ? '#f03721' : '#0b222c'}`,
                }}
              >
                <Img src={staticFile('karoo-dash.png')} style={{ width: '100%', display: 'block' }} />
              </div>
              <div
                style={{
                  flex: 1,
                  padding: 28,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  textAlign: 'center',
                  background: '#0f2b36',
                }}
              >
                <div
                  style={{
                    border: `4px dashed ${step === 1 ? lime : '#84a9b6'}`,
                    borderRadius: 20,
                    padding: '28px 20px',
                    width: '100%',
                  }}
                >
                  <div style={{ fontSize: 34, fontWeight: 850, color: lime }}>待補 Karoo 3 實機圖</div>
                  <div style={{ fontSize: 32, color: ice, marginTop: 14, lineHeight: 1.4 }}>
                    原生地圖與補給車
                    <br />
                    含路線與車友點位
                  </div>
                  <div style={{ fontSize: 32, color: '#9bc0cc', marginTop: 14 }}>karoo-map.png</div>
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Right: Feature cards */}
      <div style={{ flex: 1, maxWidth: 1180, display: 'flex', flexDirection: 'column', gap: 28 }}>
        <div
          style={{
            padding: '26px 34px',
            borderRadius: 26,
            background: step === 0 ? lime : '#194452',
            color: step === 0 ? ink : 'white',
            border: step === 0 ? '4px solid #fff9' : '3px solid #356774',
          }}
        >
          <div style={{ fontSize: 42, fontWeight: 850 }}>上方 1/4 約騎儀表板（1 欄置頂）</div>
          <div style={{ fontSize: 34, marginTop: 10, color: step === 0 ? '#10313d' : ice }}>
            3 秒功率＋90 秒彩色走勢圖｜底排：總距離・坡度・單圈 NP・單圈時間
          </div>
        </div>

        <div
          style={{
            padding: '26px 34px',
            borderRadius: 26,
            background: step === 1 ? lime : '#194452',
            color: step === 1 ? ink : 'white',
            border: step === 1 ? '4px solid #fff9' : '3px solid #356774',
          }}
        >
          <div style={{ fontSize: 42, fontWeight: 850 }}>下方 3/4 原生地圖看隊友與補給車</div>
          <div style={{ fontSize: 34, marginTop: 10, color: step === 1 ? '#10313d' : ice }}>
            路線導航不中斷，車友點位與 🚐 補給車圖示直接顯示在原生地圖上
          </div>
        </div>

        <div
          style={{
            padding: '26px 34px',
            borderRadius: 26,
            background: step === 2 ? lime : '#194452',
            color: step === 2 ? ink : 'white',
            border: step === 2 ? '4px solid #fff9' : '3px solid #356774',
            display: 'flex',
            alignItems: 'center',
            gap: 28,
          }}
        >
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: 42, fontWeight: 850 }}>聊天不彈窗・大字顯示</div>
            <div style={{ fontSize: 34, color: step === 2 ? '#10313d' : ice, marginTop: 10, lineHeight: 1.4 }}>
              訊息靜靜顯示不遮路況，可設定一頁「儀表板＋聊天」各半
              <br />
              車錶僅顯示聊天，發話請用手機網頁聊天室
            </div>
          </div>
          {flags.karooChat && (
            <Img
              src={staticFile('karoo-chat.png')}
              style={{ height: 180, borderRadius: 14, border: '3px solid #fff6', flexShrink: 0 }}
            />
          )}
        </div>
      </div>
    </AbsoluteFill>
  );
}

/** S06: Garmin install & pair (Beta review placeholder + supported models) */
export function GarminSetupCard({ step }: { step: 0 | 1 | 2 }) {
  // step 0: Beta store + models live, step 1: 530/830 batch, step 2: paste code in Garmin Connect App
  const scale = 650 / 860;
  const phoneFile = step === 2 ? 'garmin-pair.png' : 'garmin-install.png';
  const focus: Rect = step === 2 ? [63, 415, 174, 30] : [31, 406, 350, 48];
  return (
    <AbsoluteFill
      style={{
        background: BG,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 54,
        padding: '0 64px',
      }}
    >
      {/* Left: Supported models & 4-step flow */}
      <div style={{ flex: 1, maxWidth: 880, display: 'flex', flexDirection: 'column', gap: 22 }}>
        <div
          style={{
            padding: '24px 32px',
            borderRadius: 24,
            background: '#133542',
            border: `4px dashed ${step === 0 ? lime : '#84a9b6'}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <div>
            <div style={{ fontSize: 38, fontWeight: 850, color: lime }}>Connect IQ 商店・Beta 送審中</div>
            <div style={{ fontSize: 32, color: ice, marginTop: 6 }}>正式上架後，直接點加入頁按鈕安裝</div>
          </div>
          <div
            style={{
              padding: '10px 24px',
              borderRadius: 14,
              background: '#c2fa5522',
              border: '3px solid ' + lime,
              color: lime,
              fontSize: 34,
              fontWeight: 850,
            }}
          >
            BETA
          </div>
        </div>

        <div style={{ display: 'flex', gap: 20 }}>
          <div
            style={{
              flex: 1.15,
              padding: '24px 28px',
              borderRadius: 24,
              background: step === 0 ? lime : '#194452',
              color: step === 0 ? ink : 'white',
              border: step === 0 ? '4px solid #fff9' : '3px solid #356774',
            }}
          >
            <div style={{ fontSize: 36, fontWeight: 850 }}>⚡ 即時回報（11 款）</div>
            <div style={{ fontSize: 32, lineHeight: 1.4, marginTop: 10, color: step === 0 ? '#10313d' : ice }}>
              Edge 540／840／1040／1050
              <br />
              550／850／1060／Explore／MTB
            </div>
          </div>
          <div
            style={{
              flex: 0.95,
              padding: '24px 28px',
              borderRadius: 24,
              background: step === 1 ? lime : '#194452',
              color: step === 1 ? ink : 'white',
              border: step === 1 ? '4px solid #fff9' : '3px solid #356774',
            }}
          >
            <div style={{ fontSize: 36, fontWeight: 850, whiteSpace: 'nowrap' }}>⏱ 5 分鐘批次（3 款）</div>
            <div style={{ fontSize: 32, lineHeight: 1.4, marginTop: 10, color: step === 1 ? '#10313d' : ice }}>
              Edge 530／830
              <br />
              1030 Plus
            </div>
          </div>
        </div>

        <div
          style={{
            padding: '24px 32px',
            borderRadius: 24,
            background: step === 2 ? lime : '#194452',
            color: step === 2 ? ink : 'white',
            border: step === 2 ? '4px solid #fff9' : '3px solid #356774',
          }}
        >
          <div style={{ fontSize: 36, fontWeight: 850 }}>每次活動配對步驟</div>
          <div style={{ fontSize: 32, lineHeight: 1.42, marginTop: 8, color: step === 2 ? '#10313d' : ice }}>
            複製 6 位數配對碼 482915 → Garmin Connect App → CycleEagleEye → 設定貼上
          </div>
        </div>
      </div>

      {/* Right: Phone GarminGuide */}
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
        <div
          style={{
            position: 'relative',
            borderRadius: 30,
            border: '8px solid #040f17',
            boxShadow: '0 0 0 2px #a4bbc1',
            overflow: 'hidden',
            width: 412 * scale,
            height: 650,
            boxSizing: 'content-box',
          }}
        >
          <Img src={staticFile(phoneFile)} style={{ width: '100%' }} />
          <div
            style={{
              position: 'absolute',
              left: focus[0] * scale - 4,
              top: focus[1] * scale - 4,
              width: focus[2] * scale + 8,
              height: focus[3] * scale + 8,
              border: '6px solid #f03721',
              borderRadius: 16,
              boxShadow: '0 0 0 3px #fff9',
            }}
          />
        </div>
      </div>
    </AbsoluteFill>
  );
}

/** S07: Garmin in-ride full-page big-font dashboard + spare page tip */
export function GarminRideCard({ step, dark }: { step: 0 | 1 | 2 | 3; dark: boolean }) {
  // step 0: power + 90s graph, step 1: 2x2 + bottom TIME, step 2: spare page tip, step 3: phone+BT & limits
  const imgW = 350;
  const imgH = Math.round(imgW * (1462 / 754)); // ~678 px
  // Highlight rects relative to cropped 754x1462 Edge 1040 image
  const zoneBox: Rect | null =
    step === 0 ? [95, 195, 562, 415] : step === 1 ? [95, 905, 562, 235] : null;
  const s = imgW / 754;
  return (
    <AbsoluteFill
      style={{
        background: BG,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 64,
        padding: '0 72px',
      }}
    >
      {/* Left: Edge 1040 simulator screenshot */}
      <div
        style={{
          position: 'relative',
          width: imgW,
          height: imgH,
          borderRadius: 36,
          overflow: 'hidden',
          background: '#fff',
          boxShadow: '0 16px 40px #0008',
        }}
      >
        <Img
          src={staticFile(dark ? 'garmin-1040-dark.png' : 'garmin-1040-light.png')}
          style={{ width: '100%', height: '100%', display: 'block' }}
        />
        {zoneBox && (
          <div
            style={{
              position: 'absolute',
              left: zoneBox[0] * s,
              top: zoneBox[1] * s,
              width: zoneBox[2] * s,
              height: zoneBox[3] * s,
              border: '6px solid #f03721',
              borderRadius: 16,
              boxShadow: '0 0 0 3px #fff9',
            }}
          />
        )}
      </div>

      {/* Right: Detailed callouts */}
      <div style={{ flex: 1, maxWidth: 1180, display: 'flex', flexDirection: 'column', gap: 16 }}>
        {[
          [
            '整頁大字儀表板（1 格整頁）',
            '3 秒大字功率＋90 秒 7 色走勢圖＋2×2 四格數據（速・風・踏頻・心率・坡度）',
          ],
          [
            '底部單圈 NP・總距離・右下目前時間',
            '也可在設定切換顯示最新車隊聊天訊息（新訊息亮底提醒）',
          ],
          [
            '不想看這頁？另開一頁放著！',
            'Garmin 必佔一格資料欄位才能回報——翻回原本頁面，定位一樣照常跑',
          ],
          [
            '騎乘提醒與平台限制',
            '帶手機、開藍牙（Connect App 別關）｜Garmin 看不到補給車、不能回話',
          ],
        ].map(([title, desc], i) => {
          const on = step === i;
          return (
            <div
              key={title}
              style={{
                padding: '18px 28px',
                borderRadius: 22,
                background: on ? lime : '#194452',
                color: on ? ink : 'white',
                border: on ? '4px solid #fff9' : '3px solid #356774',
              }}
            >
              <div style={{ fontSize: 38, fontWeight: 850 }}>{title}</div>
              <div style={{ fontSize: 32, lineHeight: 1.32, marginTop: 6, color: on ? '#10313d' : ice }}>
                {desc}
              </div>
            </div>
          );
        })}
      </div>
    </AbsoluteFill>
  );
}

/** S08 opening chapter 2 card */
export function ChapterTwoCard({ t }: { t: number }) {
  return (
    <AbsoluteFill style={{ padding: '56px 84px', background: BG }}>
      <TopographicBg />
      <div style={{ fontSize: 44, fontWeight: 800, color: lime, position: 'relative' }}>第 2 章　沒車錶用這個</div>
      <div style={{ fontSize: 78, fontWeight: 850, marginTop: 14, position: 'relative' }}>
        免費 Traccar Client 背景回報
      </div>
      <div
        style={{
          marginTop: 34,
          padding: '28px 38px',
          borderRadius: 24,
          background: '#194452',
          border: '3px solid ' + lime,
          fontSize: 40,
          lineHeight: 1.45,
          position: 'relative',
          transform: `translateY(${(1 - clamp(t / 0.4)) * 24}px)`,
        }}
      >
        已停用耗電的手機網頁定位 → 一律改用 <b style={{ color: lime }}>Traccar Client</b>
      </div>
      <div style={{ display: 'flex', gap: 36, marginTop: 34, position: 'relative' }}>
        {[
          ['🔋 關螢幕也省電', '背景持續回報位置，不用把網頁開在前景恆亮。'],
          ['⚡ 三步驟一鍵搞定', '下載 App → 按「一鍵設定」確定 → 打開「持續追蹤」。'],
        ].map(([title, desc]) => (
          <div
            key={title}
            style={{
              flex: 1,
              padding: '30px 38px',
              borderRadius: 26,
              background: '#133542e8',
              border: '3px solid #356774',
            }}
          >
            <div style={{ fontSize: 46, fontWeight: 850, color: lime }}>{title}</div>
            <div style={{ fontSize: 35, color: ice, marginTop: 14, lineHeight: 1.4 }}>{desc}</div>
          </div>
        ))}
      </div>
    </AbsoluteFill>
  );
}

/** S10: Outro reassurance card */
export function OutroCard({ t, step }: { t: number; step: 0 | 1 | 2 }) {
  const cards = [
    ['⏱ 自動收發窗口', '開騎前 30 分鐘才開始收，時間到自動停（也可提早按「完成約騎」）。'],
    ['🔋 騎完記得關 Traccar', '用 Traccar Client 的朋友，騎完記得回 App 關掉「持續追蹤」省電。'],
    ['🎬 V7 下載紀念影片', '騎完到活動回顧頁，跟著下一支教學 V7 下載這趟約騎紀念影片！'],
  ] as const;
  return (
    <AbsoluteFill style={{ padding: '48px 72px', background: BG }}>
      <TopographicBg />
      <div style={{ fontSize: 78, fontWeight: 850, position: 'relative' }}>
        {step === 2 ? '下一支　/　V7 紀念影片' : '安心出發・安全返家'}
      </div>
      <div style={{ display: 'flex', gap: 32, marginTop: 46, position: 'relative' }}>
        {cards.map(([title, desc], i) => {
          const on = step === i;
          return (
            <div
              key={title}
              style={{
                flex: 1,
                height: 440,
                padding: '34px 36px',
                borderRadius: 28,
                background: on ? lime : '#194452',
                color: on ? ink : 'white',
                border: on ? '4px solid #fff9' : '3px solid #356774',
                transform: `translateY(${(1 - clamp((t - 0.14 * i) / 0.42)) * 28}px)`,
              }}
            >
              <div style={{ fontSize: 44, fontWeight: 850 }}>{title}</div>
              <div style={{ fontSize: 35, lineHeight: 1.45, marginTop: 22, color: on ? '#10313d' : ice }}>
                {desc}
              </div>
            </div>
          );
        })}
      </div>
    </AbsoluteFill>
  );
}
