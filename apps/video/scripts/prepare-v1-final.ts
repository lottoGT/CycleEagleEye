/** 取自先前 EOX 示範約騎實錄的局部。裁掉舊字幕、舊註記與網址列。 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { SSD_OUTPUT_DIR, TUTORIAL_ASSET_DIR } from './tutorial-lib.js';

const input = path.join(SSD_OUTPUT_DIR, 'V1-預覽.mp4');
const out = path.join(TUTORIAL_ASSET_DIR, 'v1', 'screen');
fs.mkdirSync(out, { recursive: true });
function crop(name: string, start: number, filter: string, duration?: number) {
  const codec = duration ? ['-t', String(duration), '-c:v', 'libx264', '-crf', '16'] : ['-frames:v', '1'];
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-ss', String(start), '-i', input, '-an',
    '-vf', filter, ...codec, path.join(out, name)]);
}
crop('broadcast.mp4', 14, 'crop=1920:800:0:0', 4.6);
crop('rank.png', 17, 'crop=246:272:6:44');
crop('camera.png', 17, 'crop=392:266:1514:44');
crop('elevation.png', 17, 'crop=536:56:8:974');
crop('chat.mp4', 36.8, 'crop=374:435:1522:136', 3.6);
