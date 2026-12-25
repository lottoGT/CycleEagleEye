/** V3 教學影片的 Remotion 入口（素材與字幕由 scripts/v3-render.ts 傳入）。 */
import React from 'react';
import { AbsoluteFill, Composition, registerRoot, Sequence, useCurrentFrame, useVideoConfig } from 'remotion';
import { Desktop, ice, ink, lime, Subtitles, type Rect } from '../common/Desktop.js';
import type { Shot } from '../common/narration.js';
import { Apply, Compare, CompareTableStill, IntroCard, StepsCard, SummaryCard } from './Cards.js';
import { FPS, HEIGHT, SHOTS, SLOTS, WIDTH, type NormRect, type SlotAsset } from './plan.js';

export type V3Props = {
  shots: Shot[];
  /** 設定頁各張截圖的元素位置（CSS px） */
  rects: Record<string, Record<string, Rect>>;
  /** 沒申請截圖的紅框 */
  leftFocus: Record<string, NormRect[]>;
  /** 已放入的素材格 */
  slots: Record<string, SlotAsset>;
};

const COMPARE_KEY: Record<string, string> = {
  S05: 'CESIUM_ION_TOKEN',
  S07: 'GOOGLE_MAPS_API_KEY',
  S09: 'CWA_API_KEY',
  S11: 'TDX_CLIENT_ID',
  S13: 'STRAVA_CLIENT_ID',
};

const union = (...rects: Rect[]): Rect => {
  const x = Math.min(...rects.map((r) => r[0]));
  const y = Math.min(...rects.map((r) => r[1]));
  return [x, y, Math.max(...rects.map((r) => r[0] + r[2])) - x, Math.max(...rects.map((r) => r[1] + r[3])) - y];
};

type Cut = { from: number; file: string; center: [number, number]; zoom: number; focus?: Rect };

function setupCuts(id: string, c: (i: number) => number, rects: V3Props['rects']): Cut[] {
  const r = (file: string, key: string) => rects[file]![key]!;
  const cut = (from: number, file: string, center: [number, number], zoom: number, ...keys: string[]): Cut => ({
    from,
    file,
    center,
    zoom,
    focus: keys.length ? union(...keys.map((k) => r(file, k))) : undefined,
  });
  switch (id) {
    case 'S02':
      return [
        cut(0, 'setup-first', [640, 370], 2.4, 'pass'),
        cut(c(1), 'setup-first-filled', [640, 480], 2.4, 'pass', 'confirm', 'hint'),
        cut(c(2), 'setup-first-filled', [640, 540], 2.4, 'submit'),
      ];
    case 'S03':
      return [
        cut(0, 'setup-cards', [407, 622], 2.4, 'compare'),
        cut(c(1), 'setup-cards', [465, 151], 2.4, 'intro'),
        cut(c(2), 'setup-cards', [407, 640], 2.4, 'input', 'apply'),
      ];
    case 'S15':
      return [
        cut(0, 'setup-pasted', [407, 390], 2.4, 'input'),
        cut(c(0) + (c(1) - c(0)) * 0.6, 'setup-pasted', [407, 390], 2.4, 'save'),
        cut(c(1), 'setup-saved', [407, 390], 2.4, 'badge'),
        cut(c(2), 'setup-saved', [407, 390], 2.4),
        cut(c(3), 'setup-garmin', [640, 425], 2.05, 'compare'),
        cut(c(4), 'setup-garmin', [640, 425], 2.05, 'input'),
      ];
    case 'S16':
      return [
        cut(0, 'setup-banner', [640, 195], 2.0, 'banner'),
        cut(c(1), 'setup-banner', [800, 195], 2.4, 'restart'),
        cut(c(1) + (c(2) - c(1)) * 0.65, 'setup-restarting', [640, 195], 2.0, 'banner'),
        cut(c(2), 'setup-login', [640, 500], 2.4, 'pass', 'submit'),
      ];
    default:
      return [];
  }
}

function Overlay({ text }: { text: string }) {
  return (
    <div style={{ position: 'absolute', left: 0, right: 0, bottom: 36, textAlign: 'center' }}>
      <span style={{ fontSize: 44, fontWeight: 850, background: ink, color: lime, padding: '14px 36px', borderRadius: 999, boxShadow: '0 6px 24px #0007' }}>{text}</span>
    </div>
  );
}

function Content({ shot, t, props }: { shot: Shot; t: number; props: V3Props }) {
  const { id, cues } = shot;
  const c = (i: number) => cues[Math.min(i, cues.length - 1)]!.startMs / 1000;
  const cue = Math.max(0, cues.filter((x) => x.startMs / 1000 <= t + 1 / FPS).length - 1);
  if (id === 'S01') return <IntroCard t={t} cue={cue} />;
  if (id === 'S04') return <StepsCard t={t} cue={cue} />;
  if (id === 'S17') return <SummaryCard t={t} next={cue >= 1} />;

  const slot = SLOTS.find((s) => s.shot === id);
  if (slot?.kind === 'apply') return <Apply def={slot} asset={props.slots[slot.slotId]} cue={cue} />;
  if (slot) {
    const lower = id.toLowerCase();
    return (
      <Compare
        def={slot}
        asset={props.slots[slot.slotId]}
        fieldKey={COMPARE_KEY[id]!}
        left={`cmp-${lower}-without.png`}
        leftFocus={props.leftFocus[id] ?? []}
        withOn={cue >= slot.focusCue}
        withFrom={c(slot.focusCue)}
        t={t - c(2)}
        chip={id === 'S11' && cue >= 2 ? '內建每月配額保護' : undefined}
      />
    );
  }

  const cuts = setupCuts(id, c, props.rects);
  const now = cuts.filter((x) => x.from <= t + 1 / FPS).at(-1)!;
  return (
    <Desktop file={now.file} center={now.center} zoom={now.zoom} focus={now.focus} age={t - now.from}>
      {id === 'S15' && cue === 2 && <Overlay text="🔑 金鑰就像家裡鑰匙，不要給別人" />}
      {id === 'S15' && cue >= 3 && <Overlay text="Garmin 商店網址：留白＝官方商店頁" />}
    </Desktop>
  );
}

function Scene({ shot, i, total, props }: { shot: Shot; i: number; total: number; props: V3Props }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const t = frame / fps;
  const plan = SHOTS.find((s) => s.id === shot.id)!;
  const cue = shot.cues.filter((c) => c.startMs <= t * 1000 + 40).at(-1) ?? shot.cues[0]!;
  return (
    <AbsoluteFill style={{ background: ink, color: 'white', fontFamily: '"PingFang TC", Arial, sans-serif' }}>
      <div style={{ display: 'flex', alignItems: 'center', height: 112, padding: '0 62px', gap: 32, whiteSpace: 'nowrap' }}>
        <div style={{ fontSize: 36, fontWeight: 800, color: lime }}>CycleEagleEye　/　V3</div>
        <div style={{ fontSize: 46, fontWeight: 800 }}>{plan.label}</div>
        <div style={{ marginLeft: 'auto', color: ice, fontSize: 32 }}>{plan.hint}</div>
      </div>
      <div style={{ position: 'absolute', left: 0, top: 112, width: WIDTH, height: 730, overflow: 'hidden' }}>
        <Content shot={shot} t={t} props={props} />
      </div>
      <Subtitles cue={cue} />
      <div style={{ position: 'absolute', bottom: 0, height: 8, background: lime, width: (100 * (i + t / shot.seconds)) / total + '%' }} />
    </AbsoluteFill>
  );
}

const frames = (shots: Shot[]) => shots.reduce((n, s) => n + Math.round(s.seconds * FPS), 0);

function Movie(props: V3Props) {
  let from = 0;
  return (
    <AbsoluteFill>
      {props.shots.map((shot, i) => {
        const start = from;
        const length = Math.round(shot.seconds * FPS);
        from += length;
        return (
          <Sequence key={shot.id} name={shot.id} from={start} durationInFrames={length}>
            <Scene shot={shot} i={i} total={props.shots.length} props={props} />
          </Sequence>
        );
      })}
    </AbsoluteFill>
  );
}

registerRoot(() => (
  <>
    <Composition
      id="V3-HostKeys"
      component={Movie}
      width={WIDTH}
      height={HEIGHT}
      fps={FPS}
      durationInFrames={1}
      defaultProps={{ shots: [], rects: {}, leftFocus: {}, slots: {} } as V3Props}
      calculateMetadata={({ props }) => ({ durationInFrames: Math.max(1, frames(props.shots)) })}
    />
    <Composition id="V3-Compare" component={CompareTableStill} width={WIDTH} height={HEIGHT} fps={FPS} durationInFrames={1} />
  </>
));
