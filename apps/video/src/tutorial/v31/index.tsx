import React from 'react';
import {
  AbsoluteFill,
  Composition,
  Img,
  OffthreadVideo,
  Sequence,
  interpolate,
  registerRoot,
  staticFile,
  useCurrentFrame,
} from 'remotion';
import { cards, notes, taps, wrapZh } from './cards.js';
import { shots, total, type Subtitles } from './plan.js';

const lime = '#c2fa55',
  ice = '#d5e7ea',
  ink = '#081d27',
  coral = '#ff603d';
const pos = (left: number, top: number, width?: number, height?: number): React.CSSProperties => ({
  position: 'absolute',
  left,
  top,
  width,
  height,
});
const rise = (s: number) =>
  interpolate(s, [0, 0.45], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
const media: React.CSSProperties = { ...pos(0, 0), width: '100%', height: '100%', objectFit: 'cover' };

function GroupChat({ s }: { s: number }) {
  return (
    <AbsoluteFill style={{ background: '#ecf1e9', color: ink, fontSize: 29 }}>
      <div style={{ background: ink, color: 'white', textAlign: 'center', fontWeight: 800, padding: '26px 0' }}>
        山海晨騎　／　群組
      </div>
      <div style={{ margin: '22px 24px 12px', fontWeight: 700 }}>主辦人　·　阿明</div>
      <div style={{ margin: '0 20px 14px', padding: 20, background: 'white', borderRadius: 22 }}>
        週日一起騎！
        <br />
        點自己的連結加入。
      </div>
      {['車手邀請連結', '補給車連結', '觀戰連結'].map((title, i) => {
        const u = rise(s - 1.3 - i * 2.3);
        return (
          <div
            key={title}
            style={{
              margin: '0 20px 14px',
              background: 'white',
              borderRadius: 20,
              padding: '19px 10px',
              opacity: u,
              transform: 'translateY(' + (1 - u) * 23 + 'px)',
              borderLeft: '8px solid ' + ['#3777ec', '#ff9535', '#259476'][i],
            }}
          >
            <div style={{ fontWeight: 900, marginBottom: 10 }}>{title}　↗</div>
            <div style={{ fontFamily: 'Arial', fontSize: 29, letterSpacing: -1, color: '#1564b7' }}>
              demo-mac.example.ts.net
            </div>
          </div>
        );
      })}
      <div
        style={{ margin: 'auto 18px 28px', borderRadius: 40, padding: 18, background: 'white', color: '#607276' }}
      >
        ＋　輸入訊息
      </div>
    </AbsoluteFill>
  );
}

function Highlight({ box }: { box: number[] }) {
  const [x, y, w, h] = box as [number, number, number, number];
  return (
    <div
      style={{ ...pos(x, y, w, h), border: '4px solid ' + coral, borderRadius: 12, boxShadow: '0 0 0 2px #fff9' }}
    />
  );
}
function Handset({ n, id, s, baseSeconds, seconds }: { n: number; id: string; s: number; baseSeconds: number; seconds: number }) {
  const bs = (s / seconds) * baseSeconds;
  const playbackRate = Math.min(1, baseSeconds / seconds);
  const still =
    n === 2
      ? bs < 2
        ? 'dev0'
        : bs < 4
          ? 'dev1'
          : bs < 6
            ? 'dev2'
            : 'van'
      : n === 3
        ? bs < 2
          ? 'privacy'
          : bs < 4
            ? 'search'
            : bs < 7.5
              ? 'circle'
              : 'done'
        : n === 15
          ? 'recap'
          : null;
  return (
    <div
      style={{
        ...pos(99, 47, 469, 986),
        background: '#07131a',
        borderRadius: 57,
        border: '3px solid #91a9ae',
        boxShadow: '0 20px 48px #0008,0 0 0 7px #132d38',
      }}
    >
      <div
        style={{
          ...pos(11, 13, 390, 844),
          transformOrigin: 'top left',
          transform: 'scale(1.13)',
          borderRadius: 33,
          overflow: 'hidden',
          background: 'white',
        }}
      >
        {n === 1 ? (
          <GroupChat s={bs} />
        ) : still ? (
          <Img src={staticFile(still + '.png')} style={media} />
        ) : (
          <OffthreadVideo muted playbackRate={playbackRate} src={staticFile('phone/' + id + '.mp4')} style={media} />
        )}
        {n === 2 && bs < 6 && (
          <div
            style={{
              ...pos(32, 571, 326),
              fontSize: 30,
              fontWeight: 800,
              textAlign: 'center',
              background: ink,
              color: 'white',
              padding: 16,
              borderRadius: 14,
            }}
          >
            配對資料已隱藏
          </div>
        )}
        {n === 2 && bs >= 6 && (
          <>
            <Highlight box={[211, 4, 63, 56]} />
            <Highlight box={[277, 5, 105, 54]} />
          </>
        )}
        {n === 3 && bs > 8 && <Highlight box={[20, 374, 349, 158]} />}
        {n === 6 && bs < 5.6 && (
          <>
            <Highlight box={[6, 758, 377, 54]} />
            <div
              style={{
                ...pos(288, 696),
                color: coral,
                fontSize: 57,
                fontWeight: 900,
                WebkitTextStroke: '1px white',
              }}
            >
              ↘
            </div>
          </>
        )}
        {n === 7 && bs < 2.7 && (
          <div
            style={{
              ...pos(133, 697),
              color: coral,
              fontSize: 64,
              fontWeight: 900,
              WebkitTextStroke: '1px white',
            }}
          >
            ↓
          </div>
        )}
        {n === 12 && bs >= 5 && <Highlight box={[64, 574, 197, 98]} />}
        {(taps[n] ?? []).map(([at = 0, x = 0, y = 0]) => {
          const t = (bs - at + 0.23) / 0.72;
          if (t < 0 || t > 1) return null;
          return (
            <div
              key={at}
              style={{
                ...pos(x - 32, y - 32, 64, 64),
                borderRadius: 99,
                background: '#ff7a3888',
                border: '5px solid #ff5928',
                boxShadow: '0 0 0 3px white',
                opacity: Math.min(1, 2 - 2 * t),
                transform: 'scale(' + (0.38 + t) + ')',
              }}
            />
          );
        })}
      </div>
    </div>
  );
}

const KAROO_MAP_SECONDS = 14.0;

function Karoo({ s, dash, seconds }: { s: number; dash: boolean; seconds: number }) {
  // Boxes follow the zoomed-power dashboard (dash.png = DashScreenshotTest zoom-b-z2-to-z4, 474x191):
  // 3 s power badge, auto-zoomed 90 s chart, right column (wind, HR, cadence), 2x2 grid (speed, distance, grade, lap NP).
  const box = s < 3 ? [0, 0, 112, 52] : s < 6 ? [0, 0, 354, 104] : s < 9 ? [354, 0, 120, 191] : [0, 104, 354, 87];
  return (
    <div
      style={{
        ...pos(49, 65, 570, 950),
        background: '#07131a',
        borderRadius: 85,
        border: '5px solid #587482',
        boxShadow: '0 12px 40px #0009',
        textAlign: 'center',
      }}
    >
      <div
        style={{
          ...pos(43, 64, 474, 800),
          background: 'repeating-linear-gradient(135deg,#15313f,#15313f 22px,#183743 22px,#183743 44px)',
          overflow: 'hidden',
          borderRadius: 14,
        }}
      >
        {/* Real Karoo 3 native-map capture (480x800, 14 s, demo ride; no pairing code or server URL on screen). */}
        <OffthreadVideo
          muted
          playbackRate={Math.min(1, KAROO_MAP_SECONDS / seconds)}
          src={staticFile('karoo-map.mp4')}
          style={{ ...pos(0, 0, 474, 800), objectFit: 'cover' }}
        />
        {dash && (
          <>
            <Img src={staticFile('dash.png')} style={pos(0, 0, 474, 191)} />
            <Highlight box={box} />
            <div
              style={{
                ...pos(box[0]! + box[2]! / 2 - 33, box[1]! + box[3]! - 18, 66),
                fontSize: 62,
                color: coral,
                WebkitTextStroke: '2px white',
              }}
            >
              ↑
            </div>
          </>
        )}
      </div>
      <div style={{ ...pos(0, 873, 560), letterSpacing: 8, fontSize: 32, fontWeight: 900 }}>KAROO</div>
    </div>
  );
}

function Recaps({ seconds }: { seconds: number }) {
  const playbackRate = Math.min(1, 14.0 / seconds);
  return (
    <>
      <div style={{ ...pos(665, 68), fontSize: 35, fontWeight: 800, color: lime }}>V1　／　回顧　S15</div>
      <div style={{ ...pos(665, 190, 345), fontWeight: 900, fontSize: 69 }}>
        完騎
        <br />
        紀念影片
      </div>
      <div style={{ ...pos(665, 415), fontSize: 39, color: lime, fontWeight: 700 }}>
        9:16 直式
        <br />
        一鍵產出
      </div>
      {['手繪版', '3D 地圖版'].map((name, i) => (
        <div
          key={name}
          style={{ ...pos(1090 + i * 390, 28, 333), textAlign: 'center', fontWeight: 800, fontSize: 38 }}
        >
          {name}
          <div
            style={{
              ...pos(9, 61, 315, 560),
              borderRadius: 22,
              overflow: 'hidden',
              boxShadow: '0 8px 28px #0006',
            }}
          >
            <OffthreadVideo
              muted
              playbackRate={playbackRate}
              style={media}
              src={staticFile(i ? 'map3d.mp4' : 'cute.mp4')}
            />
          </div>
        </div>
      ))}
    </>
  );
}

function Details({ n, s }: { n: number; s: number }) {
  const [section, title, ...rows] = cards[n - 1]!;
  const colors =
    n === 9
      ? [
          ['主辦人', '#ffb447'],
          ['補給車', '#65b4ff'],
          ['車手', '#65e4aa'],
          ['親友', '#d3dce4'],
        ]
      : [
          ['順暢', '#63e4af'],
          ['車多', '#ffcd58'],
          ['壅塞', '#ff785d'],
        ];
  return (
    <>
      <div style={{ ...pos(668, 68), color: lime, fontSize: 35, fontWeight: 800, letterSpacing: 2 }}>
        V1　／　{section}
      </div>
      <div
        style={{
          ...pos(664, 145, 1220),
          fontWeight: 900,
          fontSize: n === 1 ? 123 : 94,
          letterSpacing: -2,
          transform: 'translateY(' + (1 - rise(s)) * 18 + 'px)',
        }}
      >
        {title}
      </div>
      <div style={pos(673, 308, 1135)}>
        {rows.map((row, i) => {
          const progress = rise(s - 0.06 - i * 0.13);
          const chips = n === 9 && i < 2 ? colors.slice(i * 2, i * 2 + 2) : n === 11 && i === 1 ? colors : null;
          return (
            <div
              key={row}
              style={{
                display: 'flex',
                alignItems: 'center',
                height: rows.length === 4 ? 77 : 99,
                borderTop: '2px solid #34525d',
                fontSize: 50,
                fontWeight: 650,
                opacity: progress,
                transform: 'translateX(' + (1 - progress) * 30 + 'px)',
              }}
            >
              <span
                style={{
                  width: 88,
                  fontSize: 34,
                  color: lime,
                  fontWeight: 800,
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                0{i + 1}
              </span>
              {chips
                ? chips.map(([label, color]) => (
                    <div key={label} style={{ display: 'flex', width: 306, alignItems: 'center' }}>
                      <div
                        style={{ width: 38, height: 38, borderRadius: 10, background: color, marginRight: 22 }}
                      />
                      {label}
                    </div>
                  ))
                : row}
            </div>
          );
        })}
      </div>
      {n === 1 && (
        <div style={{ ...pos(1290, 68), fontSize: 34, fontWeight: 800, color: '#ffbb76' }}>v3.2・內審版</div>
      )}
      {n !== 1 && notes[n] && (
        <div
          style={{ ...pos(675, 629), fontSize: 36, fontWeight: 700, color: n === 1 || n === 2 ? '#ffbb76' : ice }}
        >
          {notes[n]}
        </div>
      )}
    </>
  );
}

function Scene({ i, subs }: { i: number; subs: Subtitles }) {
  const frame = useCurrentFrame(),
    s = frame / 30,
    n = i + 1;
  const { id, seconds, baseSeconds } = shots[i]!;
  const bs = (s / seconds) * baseSeconds;
  const pair = subs[id]!;
  const found = pair.zh.findIndex((c) => s * 1000 < c.endMs);
  const idx = found >= 0 ? found : pair.zh.length - 1;
  const zh = wrapZh(id + '-' + idx, pair.zh[idx]!.text),
    en = pair.en[idx]?.text;
  return (
    <AbsoluteFill
      style={{
        fontFamily: '"PingFang TC","Heiti TC",Arial,sans-serif',
        color: '#fff',
        background: 'radial-gradient(ellipse at 12% 38%,#1b5561 0%,#0c2935 35%,#071b26 78%)',
      }}
    >
      {n === 16 && (
        <>
          <Img src={staticFile('s16-bg.png')} style={{ ...media, opacity: 0.52 }} />
          <AbsoluteFill
            style={{
              background:
                'linear-gradient(90deg, rgba(7,27,38,0.82) 0%, rgba(7,27,38,0.52) 48%, rgba(7,27,38,0.34) 100%)',
            }}
          />
        </>
      )}
      <svg width="657" height="1080" style={pos(0, 0)}>
        {Array.from({ length: 21 }, (_, j) => (
          <path
            key={j}
            d={`M -180 ${230 + j * 41} C 95 ${30 + j * 52}, 300 ${410 + j * 42}, 644 ${-45 + j * 51}`}
            fill="none"
            stroke="#78cace"
            opacity=".15"
            strokeWidth="2"
          />
        ))}
      </svg>
      {n === 13 || n === 14 ? (
        <Karoo s={bs} dash={n === 14} seconds={seconds} />
      ) : (
        <Handset n={n} id={id} s={s} baseSeconds={baseSeconds} seconds={seconds} />
      )}
      {n === 15 ? (
        <Recaps seconds={seconds} />
      ) : (
        <>
          <Details n={n} s={s} />
          <div style={{ ...pos(1650, 68), fontSize: 34, color: ice, fontWeight: 700 }}>{id}　/　16</div>
        </>
      )}
      {((n >= 4 && n <= 12) || n >= 15) && (
        <div
          style={{
            ...pos(674, n === 8 || n === 10 || n === 11 || n === 16 ? 681 : 666),
            color: '#b5d2d9',
            fontSize: 32,
          }}
        >
          {n === 15
            ? 'EOX CC BY 4.0　·　© OpenStreetMap contributors　·　AWS Terrain Tiles'
            : 'EOX Sentinel-2 cloudless 2016 · CC BY 4.0'}
        </div>
      )}
      <div
        style={{
          ...pos(632, 732, 1254, 312),
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          alignItems: 'center',
          textAlign: 'center',
          textWrap: 'balance',
          paintOrder: 'stroke fill',
          textShadow: '0 4px 6px #000',
        }}
      >
        <div
          style={{
            whiteSpace: 'pre-line',
            fontSize: 76,
            lineHeight: 1.17,
            fontWeight: 900,
            WebkitTextStroke: '6px #05121b',
          }}
        >
          {zh}
        </div>
        <div
          style={{
            fontFamily: 'Arial',
            fontSize: 46,
            lineHeight: 1.14,
            fontWeight: 700,
            WebkitTextStroke: '5px #05121b',
            marginTop: 14,
            color: '#d2f1fc',
          }}
        >
          {en}
        </div>
      </div>
      <div style={{ ...pos(0, 1070, (1920 * (shots[i]!.start + s)) / total, 10), background: lime }} />
    </AbsoluteFill>
  );
}
const Film = ({ subs }: { subs: Subtitles }) => (
  <AbsoluteFill>
    {shots.map(({ id, start, seconds }, i) => (
      <Sequence key={id} name={id} from={Math.round(start * 30)} durationInFrames={Math.round(seconds * 30)}>
        <Scene i={i} subs={subs} />
      </Sequence>
    ))}
  </AbsoluteFill>
);
const Root = () => (
  <Composition
    id="V1-Mobile"
    width={1920}
    height={1080}
    fps={30}
    durationInFrames={Math.round(total * 30)}
    component={Film}
    defaultProps={{ subs: {} }}
  />
);
registerRoot(Root);
