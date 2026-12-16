/**
 * 圖卡：標題卡、章節卡、三欄角色、隱私小卡、片尾目錄。
 * 進場時間跟著旁白句子（`shot.lines`）走，旁白唸到哪一項，那一項就亮起來。
 */
import type { ReactNode } from 'react';
import { AbsoluteFill, interpolate, spring, useCurrentFrame, useVideoConfig } from 'remotion';
import { MacHostScene, RidingScene, SofaPhoneScene, DeskScene } from '../stickman/Scenes.js';
import { ACCENT, FONT_FAMILY, INK, RIDER_JERSEYS, ROLE_COLORS } from '../theme.js';
import type { TimedShot } from '../timing.js';
import type { CatalogEntry, PrivacyCardSpec, RoleCardSpec, ShotVisual } from '../types.js';

function usePopIn(at: number) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  if (frame < at) return 0;
  return spring({ frame: frame - at, fps, config: { damping: 13, stiffness: 150 } });
}

function lineStart(shot: TimedShot, i: number): number {
  return shot.lines[Math.min(i, shot.lines.length - 1)]?.startFrame ?? 0;
}

function Heading({ text, en, color = INK }: { text: string; en: string; color?: string }) {
  const pop = usePopIn(0);
  return (
    <div style={{ textAlign: 'center', opacity: pop, transform: `translateY(${(1 - pop) * -30}px)` }}>
      <div style={{ fontSize: 76, fontWeight: 900, color }}>{text}</div>
      <div style={{ fontSize: 34, fontWeight: 700, color: color === '#fff' ? '#cbd5e1' : '#475569', marginTop: 2 }}>{en}</div>
    </div>
  );
}

// ───────────── 標題卡、章節卡 ─────────────

export function TitleCard({ title, sub }: { title: string; sub: string }) {
  const pop = usePopIn(0);
  return (
    <AbsoluteFill style={{ background: 'linear-gradient(135deg, #0f2744, #1e3a5f)', alignItems: 'center', justifyContent: 'center', fontFamily: FONT_FAMILY }}>
      <div style={{ transform: `scale(${0.8 + 0.2 * pop})`, opacity: pop, textAlign: 'center' }}>
        <div style={{ fontSize: 120, fontWeight: 900, color: '#fff' }}>{title}</div>
        <div style={{ fontSize: 56, fontWeight: 800, color: '#fde047', marginTop: 18 }}>{sub}</div>
      </div>
    </AbsoluteFill>
  );
}

export function ChapterCard({ index, title, titleEn }: { index: string; title: string; titleEn: string }) {
  const frame = useCurrentFrame();
  const slide = interpolate(frame, [0, 14], [-1920, 0], { extrapolateRight: 'clamp' });
  return (
    <AbsoluteFill style={{ background: '#f1f5f9', fontFamily: FONT_FAMILY, justifyContent: 'center' }}>
      <div style={{ transform: `translateX(${slide}px)`, background: ACCENT.blue, padding: '48px 120px', color: '#fff' }}>
        <div style={{ fontSize: 48, fontWeight: 800, opacity: 0.85 }}>{index}</div>
        <div style={{ fontSize: 110, fontWeight: 900 }}>{title}</div>
        <div style={{ fontSize: 44, fontWeight: 700, opacity: 0.9 }}>{titleEn}</div>
      </div>
    </AbsoluteFill>
  );
}

// ───────────── 三欄角色 ─────────────

function RoleScene({ role, frameOffset }: { role: RoleCardSpec['role']; frameOffset: number }) {
  const frame = useCurrentFrame();
  if (role === 'host') return <MacHostScene shirt={ROLE_COLORS.host} frameOffset={frameOffset} />;
  if (role === 'rider') return <RidingScene shirt={RIDER_JERSEYS.a} device="garmin" scale={1.7} x={0.55} frameOffset={frameOffset} />;
  // 親友：先在沙發滑手機，再切到辦公室看電腦（兩種情境輪流）
  const desk = frame - frameOffset > 75;
  return desk ? (
    <DeskScene shirt={ROLE_COLORS.spectator} hair="bun" frameOffset={frameOffset + 75} />
  ) : (
    <SofaPhoneScene shirt={ROLE_COLORS.spectator} frameOffset={frameOffset} />
  );
}

export function RolesCard({ visual, shot }: { visual: Extract<ShotVisual, { kind: 'roles' }>; shot: TimedShot }) {
  return (
    <AbsoluteFill style={{ background: '#f8fafc', fontFamily: FONT_FAMILY, padding: '50px 70px 230px', display: 'flex', flexDirection: 'column', gap: 30 }}>
      <Heading text={visual.heading} en={visual.headingEn} />
      <div style={{ flex: 1, display: 'flex', gap: 34, alignItems: 'stretch' }}>
        {visual.roles.map((r, i) => (
          <RoleColumn key={r.role} spec={r} index={i} at={lineStart(shot, i) - 6} last={i === visual.roles.length - 1} />
        ))}
      </div>
    </AbsoluteFill>
  );
}

function RoleColumn({ spec, index, at, last }: { spec: RoleCardSpec; index: number; at: number; last: boolean }) {
  const pop = usePopIn(at);
  const color = ROLE_COLORS[spec.role];
  return (
    <div style={{ flex: 1, display: 'flex', alignItems: 'center', gap: 34 }}>
      <div
        style={{
          flex: 1,
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          borderRadius: 28,
          overflow: 'hidden',
          border: `6px solid ${color}`,
          background: '#fff',
          opacity: Math.min(1, pop * 1.4),
          transform: `translateY(${(1 - pop) * 60}px) scale(${0.92 + 0.08 * pop})`,
          boxShadow: '0 14px 40px rgba(15,23,42,0.15)',
        }}
      >
        <div style={{ flex: 1, position: 'relative', minHeight: 0 }}>
          <div style={{ position: 'absolute', inset: 0 }}>
            <RoleScene role={spec.role} frameOffset={at} />
          </div>
          <div style={{ position: 'absolute', left: 16, top: 14, width: 64, height: 64, borderRadius: 999, background: color, color: '#fff', fontSize: 40, fontWeight: 900, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            {index + 1}
          </div>
        </div>
        <div style={{ background: color, color: '#fff', padding: '14px 20px 18px', textAlign: 'center' }}>
          <div style={{ fontSize: 50, fontWeight: 900 }}>
            {spec.title} <span style={{ fontSize: 32, fontWeight: 700, opacity: 0.9 }}>{spec.titleEn}</span>
          </div>
          <div style={{ fontSize: 32, fontWeight: 700 }}>{spec.detail}</div>
        </div>
      </div>
      {!last && <div style={{ fontSize: 64, fontWeight: 900, color: '#94a3b8', opacity: pop }}>→</div>}
    </div>
  );
}

// ───────────── 隱私小卡 ─────────────

function PrivacyIcon({ icon, color }: { icon: PrivacyCardSpec['icon']; color: string }) {
  const frame = useCurrentFrame();
  let body: ReactNode;
  if (icon === 'clock') {
    const a = (frame / 30) * Math.PI * 0.8;
    body = (
      <>
        <circle cx={60} cy={60} r={44} fill="#fff" stroke={color} strokeWidth={9} />
        <line x1={60} y1={60} x2={60} y2={30} stroke={INK} strokeWidth={7} strokeLinecap="round" />
        <line x1={60} y1={60} x2={60 + Math.cos(a) * 28} y2={60 + Math.sin(a) * 28} stroke={INK} strokeWidth={5} strokeLinecap="round" />
        <circle cx={60} cy={60} r={5} fill={INK} />
      </>
    );
  } else if (icon === 'home') {
    const pulse = 1 + 0.06 * Math.sin(frame / 6);
    body = (
      <>
        <circle cx={60} cy={62} r={50 * pulse} fill={`${color}22`} stroke={color} strokeWidth={5} strokeDasharray="10 8" />
        <path d="M 34 66 L 60 42 L 86 66 L 86 88 L 34 88 Z" fill="#fff" stroke={INK} strokeWidth={6} strokeLinejoin="round" />
        <rect x={53} y={70} width={14} height={18} fill={INK} />
      </>
    );
  } else {
    const on = Math.floor(frame / 20) % 2 === 0;
    body = (
      <>
        <path d="M 60 96 C 20 70 18 38 40 30 C 52 26 58 34 60 40 C 62 34 68 26 80 30 C 102 38 100 70 60 96 Z" fill={color} />
        <rect x={68} y={78} width={44} height={24} rx={12} fill={on ? ACCENT.green : '#94a3b8'} />
        <circle cx={on ? 100 : 80} cy={90} r={9} fill="#fff" />
      </>
    );
  }
  return (
    <svg viewBox="0 0 120 120" width={190} height={190}>
      {body}
    </svg>
  );
}

export function PrivacyCards({ visual, shot }: { visual: Extract<ShotVisual, { kind: 'privacy' }>; shot: TimedShot }) {
  const colors = [ACCENT.green, ACCENT.blue, ACCENT.red];
  // 第一句「放心喔！」時標題進場，之後三張卡在第二、三句間依序亮起
  const from = lineStart(shot, 0);
  const to = Math.max(from + 30, (shot.lines[shot.lines.length - 1]?.startFrame ?? from) + 10);
  return (
    <AbsoluteFill style={{ background: 'linear-gradient(180deg, #fffbeb, #fef3c7)', fontFamily: FONT_FAMILY, padding: '50px 90px 335px', display: 'flex', flexDirection: 'column', gap: 50 }}>
      <Heading text={`🔒 ${visual.heading}`} en={visual.headingEn} />
      <div style={{ flex: 1, display: 'flex', gap: 46 }}>
        {visual.cards.map((c, i) => (
          <PrivacyCard key={c.icon} spec={c} color={colors[i % colors.length]!} at={Math.round(from + ((to - from) * i) / Math.max(1, visual.cards.length - 1))} />
        ))}
      </div>
    </AbsoluteFill>
  );
}

function PrivacyCard({ spec, color, at }: { spec: PrivacyCardSpec; color: string; at: number }) {
  const pop = usePopIn(at);
  return (
    <div
      style={{
        flex: 1,
        background: '#fff',
        borderRadius: 30,
        border: `7px solid ${pop > 0.5 ? color : '#e2e8f0'}`,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 12,
        transform: `scale(${0.9 + 0.1 * pop})`,
        opacity: 0.35 + 0.65 * pop,
        boxShadow: pop > 0.5 ? `0 0 0 10px ${color}22, 0 18px 40px rgba(15,23,42,0.12)` : 'none',
      }}
    >
      <PrivacyIcon icon={spec.icon} color={color} />
      <div style={{ fontSize: 56, fontWeight: 900, color: INK }}>{spec.title}</div>
      <div style={{ fontSize: 32, fontWeight: 700, color: '#64748b' }}>{spec.titleEn}</div>
      <div style={{ fontSize: 36, fontWeight: 700, color }}>{spec.detail}</div>
    </div>
  );
}

// ───────────── 片尾目錄 ─────────────

export function CatalogCard({ visual, shot }: { visual: Extract<ShotVisual, { kind: 'catalog' }>; shot: TimedShot }) {
  const frame = useCurrentFrame();
  const host = visual.entries.filter((e) => e.audience === 'host');
  const rider = visual.entries.filter((e) => e.audience === 'rider');
  const hostAt = lineStart(shot, 0);
  const riderAt = lineStart(shot, 1);
  const activeRider = frame >= riderAt;
  return (
    <AbsoluteFill style={{ background: 'linear-gradient(135deg, #0f172a, #1e293b)', fontFamily: FONT_FAMILY, padding: '40px 90px 325px', display: 'flex', flexDirection: 'column', gap: 40 }}>
      <Heading text={visual.heading} en={visual.headingEn} color="#fff" />
      <div style={{ flex: 1, display: 'flex', gap: 50 }}>
        <CatalogColumn title="想自己開團" titleEn="Hosting a ride" entries={host} color={ACCENT.blue} at={hostAt} dim={activeRider} />
        <CatalogColumn title="想參加約騎" titleEn="Joining a ride" entries={rider} color={ACCENT.green} at={riderAt} dim={!activeRider} />
      </div>
    </AbsoluteFill>
  );
}

function CatalogColumn({ title, titleEn, entries, color, at, dim }: { title: string; titleEn: string; entries: CatalogEntry[]; color: string; at: number; dim: boolean }) {
  const pop = usePopIn(at - 4);
  return (
    <div
      style={{
        flex: 1,
        borderRadius: 30,
        border: `6px solid ${color}`,
        background: dim ? 'rgba(255,255,255,0.06)' : `${color}26`,
        padding: '28px 36px',
        display: 'flex',
        flexDirection: 'column',
        gap: 18,
        opacity: dim ? 0.5 : 1,
        transform: `scale(${dim ? 0.95 : 0.95 + 0.05 * pop})`,
      }}
    >
      <div style={{ color: '#fff', fontSize: 52, fontWeight: 900 }}>
        {title} <span style={{ fontSize: 32, fontWeight: 700, opacity: 0.8 }}>{titleEn}</span>
      </div>
      {entries.map((e) => (
        <div key={e.code} style={{ display: 'flex', alignItems: 'center', gap: 22, background: 'rgba(255,255,255,0.92)', borderRadius: 20, padding: '14px 22px' }}>
          <div style={{ fontSize: 46, fontWeight: 900, color: '#fff', background: color, borderRadius: 14, padding: '2px 18px' }}>{e.code}</div>
          <div>
            <div style={{ fontSize: 40, fontWeight: 800, color: INK }}>{e.title}</div>
            <div style={{ fontSize: 32, fontWeight: 600, color: '#64748b' }}>{e.titleEn}</div>
          </div>
        </div>
      ))}
    </div>
  );
}
