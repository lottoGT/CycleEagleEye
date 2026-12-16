import type { TutorialScript } from '../types.js';
import { V1_SCRIPT } from './v1.js';

/** 所有教學影片劇本；composition id 是 `tutorial-<id>` */
export const TUTORIAL_SCRIPTS: Record<string, TutorialScript> = {
  v1: V1_SCRIPT,
};

export function tutorialCompositionId(videoId: string): string {
  return `tutorial-${videoId}`;
}
