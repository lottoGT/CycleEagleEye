/**
 * 手繪水彩風可分享排行榜卡片與片尾（recap-painted）：
 * - 登山王榜（kom 為 null 時不出現）；
 * - 功率榜（CP20 / CP10 / CP5 / CP1，估算功率明確標「估」）；
 * - 耐力榜（維持自身 CP20 以上最長連續時間，估算標「估」）；
 * - 片尾：「CycleEagleEye」與所有 `attributions` 完整列出。
 * 全程不出現任何「搭車」或截斷相關字樣。
 */
import type { RecapKomBoard, RecapMarkerBoard, RecapScene } from '@cgel/shared';
import type { ReactNode } from 'react';
import { AbsoluteFill, Easing, interpolate, useCurrentFrame } from 'remotion';
import {
  FONT_CALLIGRAPHY,
  FONT_SANS,
  FONT_SERIF,
  RECAP_BOARD_MAX_ENTRIES,
  RECAP_GROUP_POWER_WINDOWS_S,
} from './constants.js';
import { formatEventDateTaiwan } from './PaintedOverlays.js';

function cardFade(frame: number, total: number): number {
  const edge = Math.min(12, Math.floor(total / 4));
  return interpolate(frame, [0, edge, total - edge, total], [0, 1, 1, 0], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
}

function riseStyle(frame: number, delay: number): { opacity: number; transform: string } {
  const t = interpolate(frame - delay, [0, 16], [0, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
    easing: Easing.out(Easing.cubic),
  });
  return { opacity: t, transform: `translateY(${((1 - t) * 26).toFixed(1)}px)` };
}

function formatDurationMinSec(ms: number): string {
  const totalSec = Math.max(0, Math.round(ms / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  if (min === 0) return `${sec}秒`;
  return `${min}分${String(sec).padStart(2, '0')}秒`;
}

function formatGapSec(deltaMs: number, firstLabel = '首位登頂'): string {
  const sec = Math.max(0, Math.round(deltaMs / 1000));
  if (sec === 0) return firstLabel;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return m > 0 ? `+${m}:${String(s).padStart(2, '0')}` : `+${s}s`;
}

/** 共用手繪水彩天空＋遠山剪影卡片背景（溫潤可分享質感） */
function ShareableWatercolorBackdrop({
  eventTitle,
  dateText,
  durationFrames,
  children,
}: {
  eventTitle: string;
  dateText: string;
  durationFrames: number;
  children: ReactNode;
}) {
  const frame = useCurrentFrame();
  const opacity = cardFade(frame, durationFrames);

  return (
    <AbsoluteFill
      style={{
        background: 'linear-gradient(180deg, #5daee8 0%, #a5d5f4 26%, #eef6fa 58%, #f8f5ea 100%)',
        fontFamily: FONT_SANS,
        color: '#1b3144',
        opacity,
      }}
    >
      {/* 手繪柔雲與遠山淡藍剪影裝飾 */}
      <svg
        width={1080}
        height={1920}
        viewBox="0 0 1080 1920"
        style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}
      >
        {/* 上方柔白雲朵 */}
        <g fill="#ffffff" fillOpacity={0.62}>
          <ellipse cx={180} cy={130} rx={190} ry={72} />
          <ellipse cx={300} cy={108} rx={135} ry={66} />
          <ellipse cx={890} cy={165} rx={210} ry={78} />
          <ellipse cx={760} cy={145} rx={130} ry={58} />
        </g>
        {/* 下方淡青遠山層疊 */}
        <path
          d="M 0 1660 Q 190 1540 390 1620 T 820 1560 T 1080 1620 L 1080 1920 L 0 1920 Z"
          fill="#8eb9cf"
          fillOpacity={0.32}
        />
        <path
          d="M 0 1745 Q 250 1650 560 1730 T 1080 1685 L 1080 1920 L 0 1920 Z"
          fill="#5f9c6d"
          fillOpacity={0.28}
        />
      </svg>

      {/* 頂部活動眉標 */}
      <div
        style={{
          position: 'absolute',
          top: 44,
          left: 36,
          right: 36,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          color: '#183754',
          fontSize: 42,
          fontWeight: 700,
          letterSpacing: 1,
        }}
      >
        <span
          style={{
            padding: '8px 22px',
            borderRadius: 999,
            background: 'rgba(255, 253, 246, 0.72)',
            maxWidth: 600,
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}
        >
          {eventTitle}
        </span>
        <span
          style={{
            flexShrink: 0,
            padding: '8px 22px',
            borderRadius: 999,
            background: 'rgba(255, 253, 246, 0.65)',
            whiteSpace: 'nowrap',
          }}
        >
          {dateText}
        </span>
      </div>

      {children}
    </AbsoluteFill>
  );
}

function RankBadge({ rank }: { rank: number }) {
  const styles: Record<number, { bg: string; color: string }> = {
    1: { bg: '#f59e0b', color: '#fffef7' },
    2: { bg: '#94a3b8', color: '#fffef7' },
    3: { bg: '#c97a40', color: '#fffef7' },
  };
  const st = styles[rank] ?? { bg: 'rgba(30, 58, 95, 0.12)', color: '#334e68' };
  return (
    <span
      style={{
        width: 58,
        height: 58,
        borderRadius: 29,
        background: st.bg,
        color: st.color,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        fontSize: 42,
        fontWeight: 800,
        flexShrink: 0,
      }}
    >
      {rank}
    </span>
  );
}

function EstimatedTag() {
  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '1px 10px',
        borderRadius: 999,
        background: 'rgba(217, 119, 6, 0.16)',
        border: '1.5px solid rgba(217, 119, 6, 0.48)',
        color: '#b45309',
        fontSize: 42,
        fontWeight: 800,
        lineHeight: 1.05,
        marginLeft: 6,
      }}
    >
      估
    </span>
  );
}

function RiderColorName({
  name,
  color,
  fontSize = 48,
}: {
  name: string;
  color: string;
  fontSize?: number;
}) {
  return (
    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 12, minWidth: 0, flex: 1 }}>
      <span
        style={{
          width: 20,
          height: 20,
          borderRadius: 10,
          background: color,
          boxShadow: `0 0 10px ${color}66`,
          flexShrink: 0,
        }}
      />
      <span
        style={{
          fontSize,
          fontWeight: 800,
          color: '#1b3144',
          borderBottom: `4px solid ${color}88`,
          paddingBottom: 2,
          whiteSpace: 'nowrap',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
        }}
      >
        {name}
      </span>
    </div>
  );
}

// ───────────────────────── 1. 登山王榜（KOM） ─────────────────────────

export function KomBoardCard({
  scene,
  kom,
  durationFrames,
}: {
  scene: RecapScene;
  kom: RecapKomBoard;
  durationFrames: number;
}) {
  const frame = useCurrentFrame();
  const dateText = formatEventDateTaiwan(scene.event.startsAt);
  const riderMap = new Map(scene.riders.map((r) => [r.id, r]));
  const entries = kom.entries.slice(0, RECAP_BOARD_MAX_ENTRIES);
  const firstReached = entries[0]?.reachedAt ?? 0;

  return (
    <ShareableWatercolorBackdrop
      eventTitle={scene.event.title}
      dateText={dateText}
      durationFrames={durationFrames}
    >
      <div
        style={{
          position: 'absolute',
          inset: 0,
          padding: '150px 36px 90px',
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        <div style={{ ...riseStyle(frame, 0), textAlign: 'center' }}>
          <div
            style={{
              display: 'inline-block',
              padding: '6px 24px',
              borderRadius: 999,
              background: 'rgba(217, 119, 6, 0.16)',
              color: '#9a3412',
              fontSize: 42,
              fontWeight: 800,
              letterSpacing: 3,
            }}
          >
            KING OF MOUNTAIN
          </div>
          <div
            style={{
              marginTop: 14,
              fontFamily: FONT_CALLIGRAPHY,
              fontSize: 132,
              fontWeight: 500,
              letterSpacing: 16,
              color: '#163149',
            }}
          >
            登山王
          </div>
          <div style={{ marginTop: 8, fontSize: 44, fontWeight: 600, color: '#3b5b75' }}>
            路線最高點 · 海拔 {Math.round(kom.summit.eleM)} m（{(kom.summit.distM / 1000).toFixed(2)} km）
          </div>
        </div>

        <div
          style={{
            marginTop: 42,
            padding: '28px 30px',
            borderRadius: 34,
            background: 'rgba(255, 253, 247, 0.88)',
            border: '2px solid rgba(44, 72, 92, 0.12)',
            boxShadow: '0 18px 46px rgba(18, 42, 64, 0.13)',
            display: 'flex',
            flexDirection: 'column',
            gap: 20,
          }}
        >
          {entries.length === 0 ? (
            <div style={{ textAlign: 'center', fontSize: 44, color: '#64748b', padding: 48 }}>
              尚無登頂紀錄
            </div>
          ) : (
            entries.map((entry, idx) => {
              const rider = riderMap.get(entry.riderId);
              const name = rider?.name ?? entry.riderId;
              const color = rider?.color ?? '#2563eb';
              return (
                <div
                  key={entry.riderId}
                  style={{
                    ...riseStyle(frame, 8 + idx * 5),
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 14,
                    padding: '20px 24px',
                    borderRadius: 24,
                    background: idx === 0 ? 'rgba(254, 243, 199, 0.65)' : 'rgba(241, 247, 252, 0.72)',
                    borderLeft: `8px solid ${color}`,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 18, flex: 1, minWidth: 0 }}>
                    <RankBadge rank={idx + 1} />
                    <RiderColorName name={name} color={color} fontSize={52} />
                  </div>
                  <div
                    style={{
                      flexShrink: 0,
                      fontSize: 48,
                      fontWeight: 800,
                      color: idx === 0 ? '#b45309' : '#334e68',
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {formatGapSec(entry.reachedAt - firstReached)}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </ShareableWatercolorBackdrop>
  );
}

// ───────────────────────── 1b. 站點榜（主辦人指定登山王／衝刺王） ─────────────────────────

export function MarkerBoardCard({
  scene,
  board,
  durationFrames,
}: {
  scene: RecapScene;
  board: RecapMarkerBoard;
  durationFrames: number;
}) {
  const frame = useCurrentFrame();
  const dateText = formatEventDateTaiwan(scene.event.startsAt);
  const riderMap = new Map(scene.riders.map((r) => [r.id, r]));
  const entries = board.entries.slice(0, RECAP_BOARD_MAX_ENTRIES);
  const firstReached = entries[0]?.reachedAt ?? 0;
  const isKom = board.kind === 'kom';

  return (
    <ShareableWatercolorBackdrop
      eventTitle={scene.event.title}
      dateText={dateText}
      durationFrames={durationFrames}
    >
      <div
        style={{
          position: 'absolute',
          inset: 0,
          padding: '150px 36px 90px',
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        <div style={{ ...riseStyle(frame, 0), textAlign: 'center' }}>
          <div
            style={{
              display: 'inline-block',
              padding: '6px 24px',
              borderRadius: 999,
              background: isKom ? 'rgba(217, 119, 6, 0.16)' : 'rgba(5, 150, 105, 0.16)',
              color: isKom ? '#9a3412' : '#065f46',
              fontSize: 42,
              fontWeight: 800,
              letterSpacing: 3,
            }}
          >
            {isKom ? 'KING OF MOUNTAIN' : 'SPRINT'}
          </div>
          <div
            style={{
              marginTop: 14,
              fontFamily: FONT_CALLIGRAPHY,
              fontSize: 132,
              fontWeight: 500,
              letterSpacing: 16,
              color: '#163149',
            }}
          >
            {isKom ? '登山王' : '衝刺王'}
          </div>
          <div style={{ marginTop: 8, fontSize: 44, fontWeight: 700, color: '#2b4d68' }}>
            {board.name} · {(board.distM / 1000).toFixed(2)} km
          </div>
        </div>

        <div
          style={{
            marginTop: 42,
            padding: '28px 30px',
            borderRadius: 34,
            background: 'rgba(255, 253, 247, 0.88)',
            border: '2px solid rgba(44, 72, 92, 0.12)',
            boxShadow: '0 18px 46px rgba(18, 42, 64, 0.13)',
            display: 'flex',
            flexDirection: 'column',
            gap: 20,
          }}
        >
          {entries.length === 0 ? (
            <div style={{ textAlign: 'center', fontSize: 44, color: '#64748b', padding: 48 }}>
              {isKom ? '尚無登頂紀錄' : '尚無衝刺紀錄'}
            </div>
          ) : (
            entries.map((entry, idx) => {
              const rider = riderMap.get(entry.riderId);
              const name = rider?.name ?? entry.riderId;
              const color = rider?.color ?? '#2563eb';
              return (
                <div
                  key={entry.riderId}
                  style={{
                    ...riseStyle(frame, 8 + idx * 5),
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 14,
                    padding: '20px 24px',
                    borderRadius: 24,
                    background:
                      idx === 0
                        ? isKom
                          ? 'rgba(254, 243, 199, 0.65)'
                          : 'rgba(209, 250, 229, 0.62)'
                        : 'rgba(241, 247, 252, 0.72)',
                    borderLeft: `8px solid ${color}`,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 18, flex: 1, minWidth: 0 }}>
                    <RankBadge rank={idx + 1} />
                    <RiderColorName name={name} color={color} fontSize={52} />
                  </div>
                  <div
                    style={{
                      flexShrink: 0,
                      fontSize: 48,
                      fontWeight: 800,
                      color: idx === 0 ? (isKom ? '#b45309' : '#047857') : '#334e68',
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {formatGapSec(entry.reachedAt - firstReached, isKom ? '首位登頂' : '首位衝線')}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </ShareableWatercolorBackdrop>
  );
}

// ───────────────────────── 2. 功率榜（CP20 / CP10 / CP5 / CP1） ─────────────────────────

const POWER_WINDOW_ORDER = [...RECAP_GROUP_POWER_WINDOWS_S].sort((a, b) => b - a); // 1200, 600, 300, 60

function formatCpLabel(windowS: number): { title: string; subtitle: string } {
  const mins = Math.round(windowS / 60);
  return { title: `CP${mins}`, subtitle: `最佳 ${mins} 分鐘` };
}

export function PowerBoardCard({
  scene,
  durationFrames,
}: {
  scene: RecapScene;
  durationFrames: number;
}) {
  const frame = useCurrentFrame();
  const dateText = formatEventDateTaiwan(scene.event.startsAt);
  const riderMap = new Map(scene.riders.map((r) => [r.id, r]));
  const boardByWindow = new Map(scene.boards.power.map((b) => [b.windowS, b]));

  return (
    <ShareableWatercolorBackdrop
      eventTitle={scene.event.title}
      dateText={dateText}
      durationFrames={durationFrames}
    >
      <div
        style={{
          position: 'absolute',
          inset: 0,
          padding: '140px 28px 60px',
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        <div style={{ ...riseStyle(frame, 0), textAlign: 'center' }}>
          <div
            style={{
              display: 'inline-block',
              padding: '6px 24px',
              borderRadius: 999,
              background: 'rgba(37, 99, 235, 0.14)',
              color: '#1d4ed8',
              fontSize: 42,
              fontWeight: 800,
              letterSpacing: 3,
            }}
          >
            POWER LEADERBOARD
          </div>
          <div
            style={{
              marginTop: 10,
              fontFamily: FONT_CALLIGRAPHY,
              fontSize: 122,
              fontWeight: 500,
              letterSpacing: 16,
              color: '#163149',
            }}
          >
            功率榜
          </div>
        </div>

        {/* 2×2 四個功率榜（CP20 / CP10 / CP5 / CP1） */}
        <div
          style={{
            marginTop: 26,
            display: 'grid',
            gridTemplateColumns: '1fr 1fr',
            gap: 16,
            flex: 1,
          }}
        >
          {POWER_WINDOW_ORDER.map((winS, bIdx) => {
            const board = boardByWindow.get(winS);
            const entries = (board?.entries ?? []).slice(0, RECAP_BOARD_MAX_ENTRIES);
            const lbl = formatCpLabel(winS);
            return (
              <div
                key={winS}
                style={{
                  ...riseStyle(frame, 6 + bIdx * 4),
                  padding: '20px 18px',
                  borderRadius: 28,
                  background: 'rgba(255, 253, 247, 0.90)',
                  border: '2px solid rgba(44, 72, 92, 0.12)',
                  boxShadow: '0 14px 32px rgba(18, 42, 64, 0.12)',
                  display: 'flex',
                  flexDirection: 'column',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'baseline',
                    justifyContent: 'space-between',
                    paddingBottom: 12,
                    marginBottom: 12,
                    borderBottom: '2px solid rgba(44, 72, 92, 0.10)',
                  }}
                >
                  <span style={{ fontSize: 52, fontWeight: 900, color: '#1b3144' }}>{lbl.title}</span>
                  <span style={{ fontSize: 42, fontWeight: 600, color: '#526f86' }}>{lbl.subtitle}</span>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 12, flex: 1 }}>
                  {entries.length === 0 ? (
                    <div
                      style={{
                        flex: 1,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontSize: 42,
                        color: '#64748b',
                      }}
                    >
                      尚無公開紀錄
                    </div>
                  ) : (
                    entries.map((entry, idx) => {
                      const rider = riderMap.get(entry.riderId);
                      const name = rider?.name ?? entry.riderId;
                      const color = rider?.color ?? '#2563eb';
                      return (
                        <div
                          key={entry.riderId}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 8,
                            padding: '10px 12px',
                            borderRadius: 16,
                            background:
                              idx === 0 ? 'rgba(254, 243, 199, 0.62)' : 'rgba(241, 247, 252, 0.68)',
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 1, minWidth: 0 }}>
                            <span
                              style={{
                                width: 32,
                                textAlign: 'center',
                                color: idx === 0 ? '#b45309' : '#334e68',
                                fontSize: 42,
                                fontWeight: 900,
                                fontVariantNumeric: 'tabular-nums',
                                flexShrink: 0,
                              }}
                            >
                              {idx + 1}
                            </span>
                            <RiderColorName name={name} color={color} fontSize={42} />
                          </div>
                          <div
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              fontSize: 42,
                              fontWeight: 800,
                              color: '#1b3144',
                              fontVariantNumeric: 'tabular-nums',
                              flexShrink: 0,
                            }}
                          >
                            {Math.round(entry.watts)}
                            <span style={{ fontSize: 42, fontWeight: 700, marginLeft: 2, color: '#475569' }}>
                              W
                            </span>
                            {entry.estimated && <EstimatedTag />}
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            );
          })}
        </div>

        <div
          style={{
            marginTop: 18,
            textAlign: 'center',
            fontSize: 42,
            color: '#4c657a',
            fontWeight: 600,
          }}
        >
          標註「估」為依速度、坡度與體重估算功率
        </div>
      </div>
    </ShareableWatercolorBackdrop>
  );
}

// ───────────────────────── 3. 耐力榜（Endurance） ─────────────────────────

export function EnduranceBoardCard({
  scene,
  durationFrames,
}: {
  scene: RecapScene;
  durationFrames: number;
}) {
  const frame = useCurrentFrame();
  const dateText = formatEventDateTaiwan(scene.event.startsAt);
  const riderMap = new Map(scene.riders.map((r) => [r.id, r]));
  const entries = scene.boards.endurance.entries.slice(0, RECAP_BOARD_MAX_ENTRIES);
  const maxDur = Math.max(1, entries[0]?.durationMs ?? 1);

  return (
    <ShareableWatercolorBackdrop
      eventTitle={scene.event.title}
      dateText={dateText}
      durationFrames={durationFrames}
    >
      <div
        style={{
          position: 'absolute',
          inset: 0,
          padding: '150px 36px 90px',
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        <div style={{ ...riseStyle(frame, 0), textAlign: 'center' }}>
          <div
            style={{
              display: 'inline-block',
              padding: '6px 24px',
              borderRadius: 999,
              background: 'rgba(5, 150, 105, 0.16)',
              color: '#065f46',
              fontSize: 42,
              fontWeight: 800,
              letterSpacing: 3,
            }}
          >
            ENDURANCE
          </div>
          <div
            style={{
              marginTop: 14,
              fontFamily: FONT_CALLIGRAPHY,
              fontSize: 132,
              fontWeight: 500,
              letterSpacing: 16,
              color: '#163149',
            }}
          >
            耐力榜
          </div>
          <div style={{ marginTop: 8, fontSize: 44, fontWeight: 600, color: '#3b5b75' }}>
            維持自身 CP20 以上最長連續時間
          </div>
        </div>

        <div
          style={{
            marginTop: 42,
            padding: '28px 30px',
            borderRadius: 34,
            background: 'rgba(255, 253, 247, 0.88)',
            border: '2px solid rgba(44, 72, 92, 0.12)',
            boxShadow: '0 18px 46px rgba(18, 42, 64, 0.13)',
            display: 'flex',
            flexDirection: 'column',
            gap: 20,
          }}
        >
          {entries.length === 0 ? (
            <div style={{ textAlign: 'center', fontSize: 44, color: '#64748b', padding: 48 }}>
              尚無耐力紀錄
            </div>
          ) : (
            entries.map((entry, idx) => {
              const rider = riderMap.get(entry.riderId);
              const name = rider?.name ?? entry.riderId;
              const color = rider?.color ?? '#059669';
              const ratio = Math.max(0.18, Math.min(1, entry.durationMs / maxDur));
              const barGrow = interpolate(frame - (10 + idx * 5), [0, 20], [0, ratio], {
                extrapolateLeft: 'clamp',
                extrapolateRight: 'clamp',
                easing: Easing.out(Easing.cubic),
              });
              return (
                <div
                  key={entry.riderId}
                  style={{
                    ...riseStyle(frame, 8 + idx * 5),
                    padding: '20px 24px',
                    borderRadius: 24,
                    background: idx === 0 ? 'rgba(209, 250, 229, 0.56)' : 'rgba(241, 247, 252, 0.72)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 12,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 14 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 18, flex: 1, minWidth: 0 }}>
                      <RankBadge rank={idx + 1} />
                      <RiderColorName name={name} color={color} fontSize={50} />
                    </div>
                    <div
                      style={{
                        flexShrink: 0,
                        display: 'inline-flex',
                        alignItems: 'center',
                        fontSize: 48,
                        fontWeight: 800,
                        color: '#1b3144',
                        fontVariantNumeric: 'tabular-nums',
                      }}
                    >
                      {formatDurationMinSec(entry.durationMs)}
                      {entry.estimated && <EstimatedTag />}
                    </div>
                  </div>
                  <div
                    style={{
                      height: 12,
                      borderRadius: 999,
                      background: 'rgba(30, 58, 95, 0.08)',
                      overflow: 'hidden',
                    }}
                  >
                    <div
                      style={{
                        width: `${(barGrow * 100).toFixed(1)}%`,
                        height: '100%',
                        borderRadius: 999,
                        background: color,
                      }}
                    />
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </ShareableWatercolorBackdrop>
  );
}

// ───────────────────────── 4. 片尾（CycleEagleEye + attributions） ─────────────────────────

export function PaintedOutroCard({
  scene,
  durationFrames,
  mapAttributions = [],
}: {
  scene: RecapScene;
  durationFrames: number;
  /** 地圖圖層的資料來源標示（OpenStreetMap 等），與 scene.attributions 合併、去重 */
  mapAttributions?: readonly string[];
}) {
  const frame = useCurrentFrame();
  const dateText = formatEventDateTaiwan(scene.event.startsAt);

  return (
    <ShareableWatercolorBackdrop
      eventTitle={scene.event.title}
      dateText={dateText}
      durationFrames={durationFrames}
    >
      <div
        style={{
          position: 'absolute',
          inset: 0,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '220px 48px 76px',
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', width: '100%' }}>
          <div
            style={{
              ...riseStyle(frame, 0),
              fontFamily: FONT_SERIF,
              fontSize: 98,
              fontWeight: 800,
              color: '#14304a',
              textAlign: 'center',
              letterSpacing: 2,
            }}
          >
            CycleEagleEye
          </div>

          <svg width={340} height={18} viewBox="0 0 300 18" style={{ marginTop: 22, ...riseStyle(frame, 6) }}>
            <path
              d="M 16 10 Q 110 3 150 9 T 284 8"
              fill="none"
              stroke="#d97706"
              strokeWidth={4}
              strokeLinecap="round"
              strokeOpacity={0.78}
            />
          </svg>

          <div
            style={{
              ...riseStyle(frame, 10),
              marginTop: 26,
              fontFamily: FONT_CALLIGRAPHY,
              fontSize: 82,
              letterSpacing: 12,
              color: '#2c5374',
            }}
          >
            下次一起騎
          </div>

          {/* 參與車友色點一覽（溫馨團騎紀念，絕不區分或標示任何人） */}
          <div
            style={{
              ...riseStyle(frame, 16),
              marginTop: 42,
              display: 'flex',
              flexWrap: 'wrap',
              justifyContent: 'center',
              gap: 14,
              maxWidth: 960,
            }}
          >
            {scene.riders.map((r) => (
              <div
                key={r.id}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 10,
                  padding: '8px 22px',
                  borderRadius: 999,
                  background: 'rgba(255, 253, 247, 0.85)',
                  border: `2px solid ${r.color}66`,
                  fontSize: 42,
                  fontWeight: 700,
                  color: '#1b3144',
                  maxWidth: 360,
                }}
              >
                <span style={{ width: 16, height: 16, borderRadius: 8, background: r.color, flexShrink: 0 }} />
                <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{r.name}</span>
              </div>
            ))}
          </div>
        </div>

        {/* 完整列出 scene.attributions */}
        <div
          style={{
            ...riseStyle(frame, 20),
            width: '100%',
            boxSizing: 'border-box',
            padding: '22px 28px',
            borderRadius: 22,
            background: 'rgba(255, 253, 247, 0.72)',
            border: '1.5px solid rgba(44, 72, 92, 0.12)',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            textAlign: 'center',
            fontSize: 42,
            lineHeight: 1.45,
            color: '#3b566e',
            fontWeight: 600,
          }}
        >
          {[...new Set([...mapAttributions, ...scene.attributions])].map((attr, idx) => (
            <div key={idx}>{attr}</div>
          ))}
          <div style={{ fontSize: 36, color: '#587189', marginTop: 4 }}>街景與車流為示意</div>
        </div>
      </div>
    </ShareableWatercolorBackdrop>
  );
}
