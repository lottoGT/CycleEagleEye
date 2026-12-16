/**
 * 裝置內的示意畫面（沒有真截圖時用，或疊在截圖上）：
 * - typing：通訊軟體，一個字一個字打字後送出
 * - toast：從上方滑下來的聊天通知
 * - bike-computer：Karoo／Garmin 資料頁＋聊天欄位，可選一鍵回覆
 * 大小跟著螢幕寬度縮放（以 em 為單位，根字級 = 螢幕寬 / 12）。
 */
import { interpolate, spring, useCurrentFrame, useVideoConfig } from 'remotion';
import { FONT_FAMILY, INK } from '../theme.js';
import type { Cue, MockScreen } from '../types.js';

function usePopAt(at: number): number {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  if (frame < at) return 0;
  return spring({ frame: frame - at, fps, config: { damping: 12, stiffness: 170, mass: 0.7 } });
}

export function MockScreenView({ mock, screenW, cue }: { mock: MockScreen; screenW: number; cue: (c: Cue) => number }) {
  const base = { fontFamily: FONT_FAMILY, fontSize: screenW / 12, width: '100%', height: '100%', boxSizing: 'border-box' as const };
  if (mock.kind === 'typing') return <TypingMessenger mock={mock} cue={cue} style={base} />;
  if (mock.kind === 'toast') return <Toast mock={mock} cue={cue} style={base} />;
  return <BikeComputer mock={mock} cue={cue} style={base} />;
}

type Props<K extends MockScreen['kind']> = { mock: Extract<MockScreen, { kind: K }>; cue: (c: Cue) => number; style: React.CSSProperties };

function TypingMessenger({ mock, cue, style }: Props<'typing'>) {
  const frame = useCurrentFrame();
  const typeAt = cue(mock.typeAt);
  const sendAt = Math.max(typeAt + 1, cue(mock.sendAt));
  const chars = [...mock.text];
  const typed = Math.round(interpolate(frame, [typeAt, sendAt - 4], [0, chars.length], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' }));
  const sent = frame >= sendAt;
  const sentPop = usePopAt(sendAt);
  const caret = Math.floor(frame / 12) % 2 === 0;
  return (
    <div style={{ ...style, background: '#e2e8f0', display: 'flex', flexDirection: 'column' }}>
      <div style={{ background: '#16a34a', color: '#fff', padding: '1.5em 0.6em 0.4em', fontWeight: 900, fontSize: '0.8em' }}>‹ {mock.title}</div>
      <div style={{ flex: 1, padding: '0.5em', display: 'flex', flexDirection: 'column', gap: '0.4em', justifyContent: 'flex-end' }}>
        {mock.earlier.map((m, i) => (
          <div key={i} style={{ alignSelf: 'flex-start', maxWidth: '85%' }}>
            <div style={{ fontSize: '0.5em', color: '#64748b', fontWeight: 700 }}>{m.from}</div>
            <div style={{ background: '#fff', color: INK, borderRadius: '0.6em', padding: '0.3em 0.5em', fontSize: '0.7em', fontWeight: 700 }}>{m.text}</div>
          </div>
        ))}
        {sent && (
          <div
            style={{
              alignSelf: 'flex-end',
              maxWidth: '85%',
              background: '#22c55e',
              color: '#fff',
              borderRadius: '0.6em',
              padding: '0.3em 0.5em',
              fontSize: '0.75em',
              fontWeight: 900,
              transform: `scale(${sentPop})`,
              transformOrigin: 'bottom right',
            }}
          >
            {mock.text}
          </div>
        )}
      </div>
      <div style={{ background: '#fff', padding: '0.45em 0.5em 1.1em', display: 'flex', gap: '0.3em', alignItems: 'center' }}>
        <div style={{ flex: 1, minHeight: '1.3em', border: '2px solid #cbd5e1', borderRadius: '0.7em', padding: '0.15em 0.4em', fontSize: '0.65em', color: INK, fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden' }}>
          {sent ? '' : chars.slice(0, typed).join('')}
          {!sent && frame >= typeAt && caret ? <span style={{ color: '#16a34a' }}>|</span> : null}
        </div>
        <div style={{ width: '1.3em', height: '1.3em', borderRadius: 999, background: typed > 0 && !sent ? '#16a34a' : '#94a3b8', color: '#fff', fontSize: '0.7em', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>➤</div>
      </div>
    </div>
  );
}

function Toast({ mock, cue, style }: Props<'toast'>) {
  const pop = usePopAt(cue(mock.at));
  return (
    <div style={{ ...style, position: 'relative', pointerEvents: 'none' }}>
      {pop > 0.001 && (
        <div
          style={{
            position: 'absolute',
            left: '0.4em',
            right: '0.4em',
            top: `${0.6 - (1 - pop) * 3}em`,
            background: 'rgba(255,255,255,0.97)',
            border: '0.12em solid #facc15',
            borderRadius: '0.6em',
            padding: '0.35em 0.5em',
            boxShadow: '0 8px 20px rgba(0,0,0,0.3)',
          }}
        >
          <div style={{ fontSize: '0.5em', color: '#64748b', fontWeight: 700 }}>{mock.title}</div>
          <div style={{ fontSize: '0.8em', color: INK, fontWeight: 900 }}>💬 {mock.text}</div>
        </div>
      )}
    </div>
  );
}

function BikeComputer({ mock, cue, style }: Props<'bike-computer'>) {
  const frame = useCurrentFrame();
  const msg = usePopAt(cue(mock.at));
  const replyAt = mock.reply ? cue(mock.reply.at) : Number.MAX_SAFE_INTEGER;
  const replied = frame >= replyAt;
  const press = usePopAt(replyAt);
  const field = (label: string, value: string, unit: string) => (
    <div style={{ background: '#111827', borderRadius: '0.25em', padding: '0.15em 0.3em', border: '2px solid #1f2937' }}>
      <div style={{ fontSize: '0.5em', color: '#94a3b8', fontWeight: 700 }}>{label}</div>
      <div style={{ fontSize: '1.4em', color: '#f8fafc', fontWeight: 900, lineHeight: 1.05 }}>
        {value}
        <span style={{ fontSize: '0.4em', color: '#94a3b8', marginLeft: '0.2em' }}>{unit}</span>
      </div>
    </div>
  );
  const karoo = mock.model === 'karoo';
  return (
    <div style={{ ...style, background: '#030712', padding: '0.3em', display: 'flex', flexDirection: 'column', gap: '0.25em' }}>
      {field('速度', '28.4', 'km/h')}
      {field(karoo ? '功率' : '距離', karoo ? '215' : '32.1', karoo ? 'W' : 'km')}
      <div
        style={{
          flex: 1,
          borderRadius: '0.25em',
          border: `0.1em solid ${msg > 0.5 ? '#facc15' : '#1f2937'}`,
          background: msg > 0.5 ? '#422006' : '#111827',
          padding: '0.2em 0.3em',
          display: 'flex',
          flexDirection: 'column',
          gap: '0.2em',
        }}
      >
        <div style={{ fontSize: '0.5em', color: '#94a3b8', fontWeight: 700 }}>💬 聊天</div>
        <div style={{ fontSize: '0.85em', color: '#fef08a', fontWeight: 900, transform: `scale(${msg})`, transformOrigin: 'left center' }}>{mock.message}</div>
        {mock.reply && (
          <div
            style={{
              marginTop: 'auto',
              alignSelf: 'flex-start',
              fontSize: '0.75em',
              fontWeight: 900,
              color: replied ? '#052e16' : '#e2e8f0',
              background: replied ? '#4ade80' : '#334155',
              borderRadius: '0.3em',
              padding: '0.1em 0.45em',
              transform: `scale(${replied ? 1 + 0.12 * Math.sin(Math.min(1, press) * Math.PI) : 1})`,
            }}
          >
            ↩ {mock.reply.text}
            {replied && <span style={{ fontSize: '0.6em', marginLeft: '0.4em' }}>已送出 ✓</span>}
          </div>
        )}
      </div>
    </div>
  );
}
