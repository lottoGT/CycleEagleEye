/**
 * 教學影片背景音樂。授權查證紀錄見同資料夾的 `MUSIC_CREDITS.md`。
 * 音檔由 `apps/video/scripts/fetch-tutorial-music.ts` 下載到
 * `public/local-assets/tutorial/<file>`（gitignore，不進 git）。
 */
export interface MusicTrack {
  /** 相對於 `public/local-assets/tutorial/` */
  file: string;
  title: string;
  artist: string;
  license: 'CC0-1.0';
  /** 原始發布頁（已關站，用 Wayback 快照查證） */
  sourceUrl: string;
  /** 下載來源（Wikimedia Commons 檔案頁） */
  commonsPage: string;
  downloadUrl: string;
  bytes: number;
  durationSec: number;
}

export const MUSIC_TRACK: MusicTrack = {
  file: 'music/kevin-macleod-limit-70.ogg',
  title: 'Limit 70',
  artist: 'Kevin MacLeod',
  license: 'CC0-1.0',
  sourceUrl: 'https://web.archive.org/web/20241231185827/https://freepd.com/',
  commonsPage: 'https://commons.wikimedia.org/wiki/File:Kevin_MacLeod_-_Limit_70.ogg',
  downloadUrl: 'https://upload.wikimedia.org/wikipedia/commons/8/88/Kevin_MacLeod_-_Limit_70.ogg',
  bytes: 6_920_088,
  durationSec: 301.66,
};

/** 影片片尾或說明欄可用的標示（CC0 不強制標示，但我們標） */
export const MUSIC_CREDIT_LINE = `Music: "${MUSIC_TRACK.title}" by ${MUSIC_TRACK.artist} (CC0 1.0)`;
