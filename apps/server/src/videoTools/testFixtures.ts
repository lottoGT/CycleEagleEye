/** 影片工具測試共用：假的小工具套件（不含任何 FFmpeg）與假的 fetch。只給 *.test.ts 用。 */
import { createHash } from 'node:crypto';
import { buildTgz, type TarEntry } from '../packCore/testFixtures.js';
import type { VideoToolsSpec } from './spec.js';

export const FAKE_FILES = [
  { name: 'ffmpeg', data: '#!/bin/sh\necho fake\n', executable: true },
  { name: 'libfake.dylib', data: 'lib', executable: true },
  { name: 'LICENSE.md', data: 'license', executable: false },
];

export function fakeTgz(entries?: TarEntry[]): Buffer {
  return buildTgz(entries ?? FAKE_FILES.map((f) => ({ name: `package/${f.name}`, data: f.data })));
}

export function fakeSpec(tgz: Buffer, version = '1.0.0'): VideoToolsSpec {
  return {
    version,
    url: `https://registry.example.invalid/tools-${version}.tgz`,
    integrity: `sha512-${createHash('sha512').update(tgz).digest('base64')}`,
    downloadBytes: tgz.length,
    files: FAKE_FILES.map((f) => ({ name: f.name, size: Buffer.byteLength(f.data), executable: f.executable })),
  };
}

export const respondWith = (body: Buffer, status = 200): Response =>
  new Response(new Uint8Array(body), { status, headers: { 'content-length': String(body.length) } });
