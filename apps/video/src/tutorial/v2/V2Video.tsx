import React from 'react';
import { AbsoluteFill, Sequence, useCurrentFrame, useVideoConfig } from 'remotion';
import { Subtitles, ice, ink, lime } from '../common/Desktop.js';
import type { Shot } from '../common/narration.js';
import {
  ArchitectureDiagram,
  FaqCard,
  FinderDragAnim,
  FirstRunShot,
  GatekeeperAnim,
  IntroCard,
  OtherPathsCard,
  OutroCard,
  ReleasesShot,
  RequirementsCard,
  ServerLifecycleCard,
  TailscaleGuideAnim,
} from './Cards.js';
import { buildV2SentenceJobs, english, V2_SHOTS } from './plan.js';
import type { V2SlotMap } from './slots.js';

export const COMPOSITION_V2_INSTALL = 'V2-HostInstall';
export const COMPOSITION_V2_ARCH = 'V2-Architecture';

export type V2Props = {
  shots: Shot[];
  slots?: V2SlotMap;
};

/** 供 Remotion Studio 預覽或尚未產生 captions.json 時的預設時間軸 */
export function buildDefaultV2Shots(): Shot[] {
  const jobs = buildV2SentenceJobs();
  return V2_SHOTS.map((meta) => {
    const shotJobs = jobs.filter((j) => j.shotId === meta.id);
    const allCues = shotJobs.flatMap((j) => {
      const enRow = english[jobs.indexOf(j)]!;
      return j.cues.map((c, idx) => ({ text: c.zh, en: enRow[idx]! }));
    });
    const totalMs = meta.baseSeconds * 1000;
    const stepMs = Math.round(totalMs / allCues.length);
    return {
      id: meta.id,
      seconds: meta.baseSeconds,
      cues: allCues.map((c, idx) => ({
        text: c.text,
        en: c.en,
        startMs: idx * stepMs,
        endMs: idx === allCues.length - 1 ? totalMs : (idx + 1) * stepMs,
        timestampMs: null,
        confidence: null,
      })),
    };
  });
}

export const defaultV2Props: V2Props = {
  shots: buildDefaultV2Shots(),
  slots: {},
};

export function calculateV2Metadata({ props }: { props: V2Props }) {
  const shots = props.shots?.length ? props.shots : defaultV2Props.shots;
  return {
    durationInFrames: Math.max(
      1,
      shots.reduce((sum, s) => sum + Math.round(30 * s.seconds), 0),
    ),
  };
}

function Content({
  shot,
  t,
  cueIndex,
  cueAge,
  cueProgress,
  slots,
}: {
  shot: Shot;
  t: number;
  cueIndex: number;
  cueAge: number;
  cueProgress: number;
  slots: V2SlotMap;
}) {
  switch (shot.id) {
    case 'S01':
      return <IntroCard t={t} highlightFriends={cueIndex >= 3} />;
    case 'S02':
      return <RequirementsCard cueIndex={cueIndex} />;
    case 'S03':
      return <ReleasesShot slots={slots} cueIndex={cueIndex} cueAge={cueAge} />;
    case 'S04':
      return <FinderDragAnim cueIndex={cueIndex} cueAge={cueAge} cueProgress={cueProgress} />;
    case 'S05':
      return <GatekeeperAnim cueIndex={cueIndex} cueAge={cueAge} />;
    case 'S06':
      return <FirstRunShot slots={slots} cueIndex={cueIndex} cueAge={cueAge} t={t} />;
    case 'S07':
      return <TailscaleGuideAnim cueIndex={cueIndex} cueAge={cueAge} />;
    case 'S08':
      return <ServerLifecycleCard cueIndex={cueIndex} />;
    case 'S09':
      return <ArchitectureDiagram cueIndex={cueIndex} />;
    case 'S10':
      return <OtherPathsCard cueIndex={cueIndex} />;
    case 'S11':
      return <FaqCard cueIndex={cueIndex} />;
    case 'S12':
      return <OutroCard cueIndex={cueIndex} />;
    default:
      throw new Error(`Unknown V2 shot id: ${shot.id}`);
  }
}

function Scene({ shot, i, totalShots, slots }: { shot: Shot; i: number; totalShots: number; slots: V2SlotMap }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const t = frame / fps;
  const ms = t * 1000;
  let cueIndex = 0;
  for (let idx = 0; idx < shot.cues.length; idx++) {
    if (shot.cues[idx]!.startMs <= ms + 60) cueIndex = idx;
  }
  const cue = shot.cues[cueIndex] ?? shot.cues[0]!;
  const cueAge = Math.max(0, (ms - cue.startMs) / 1000);
  const cueDur = Math.max(0.2, (cue.endMs - cue.startMs) / 1000);
  const cueProgress = Math.min(1, cueAge / cueDur);
  const meta = V2_SHOTS[i]!;

  return (
    <AbsoluteFill style={{ background: ink, color: 'white', fontFamily: '"PingFang TC", Arial, sans-serif' }}>
      <div style={{ display: 'flex', alignItems: 'center', height: 112, padding: '0 62px', gap: 32 }}>
        <div style={{ fontSize: 36, fontWeight: 800, color: lime }}>CycleEagleEye　/　V2</div>
        <div style={{ fontSize: 48, fontWeight: 800 }}>{meta.label}</div>
        <div style={{ marginLeft: 'auto', color: ice, fontSize: 34 }}>{meta.hint}</div>
      </div>
      <AbsoluteFill style={{ top: 112, height: 730, overflow: 'hidden' }}>
        <Content
          shot={shot}
          t={t}
          cueIndex={cueIndex}
          cueAge={cueAge}
          cueProgress={cueProgress}
          slots={slots}
        />
      </AbsoluteFill>
      <Subtitles cue={cue} />
      <div
        style={{
          position: 'absolute',
          bottom: 0,
          height: 8,
          background: lime,
          width: `${(100 * (i + t / shot.seconds)) / totalShots}%`,
        }}
      />
    </AbsoluteFill>
  );
}

export function V2Movie({ shots, slots = {} }: V2Props) {
  const { fps } = useVideoConfig();
  const list = shots?.length ? shots : defaultV2Props.shots;
  let cursor = 0;
  return (
    <AbsoluteFill>
      {list.map((shot, i) => {
        const from = cursor;
        const durationInFrames = Math.round(fps * shot.seconds);
        cursor += durationInFrames;
        return (
          <Sequence key={shot.id} name={shot.id} from={from} durationInFrames={durationInFrames}>
            <Scene shot={shot} i={i} totalShots={list.length} slots={slots} />
          </Sequence>
        );
      })}
    </AbsoluteFill>
  );
}

/** 供 README 輸出的乾淨無字幕 1920×1080 架構圖 */
export function V2ArchitectureStill() {
  return <ArchitectureDiagram standalone />;
}
