import { describe, expect, it } from 'vitest';
import { captureLayerChoice, parseCaptureMode } from './captureMode.js';

describe('錄影模式', () => {
  it('只有 ?capture=eox 才啟用，預設關閉', () => {
    expect(parseCaptureMode('')).toBeNull();
    expect(parseCaptureMode(null)).toBeNull();
    expect(parseCaptureMode('?tab=log')).toBeNull();
    expect(parseCaptureMode('?capture=google')).toBeNull();
    expect(parseCaptureMode('?capture=')).toBeNull();
    expect(parseCaptureMode('?capture=eox')).toBe('eox');
    expect(parseCaptureMode('?foo=1&capture=EOX')).toBe('eox');
  });

  it('永遠不用 Google 3D：有 ion token 用地形，沒有就無地形', () => {
    expect(captureLayerChoice({ googleMapsApiKey: 'g', cesiumIonToken: 'i' })).toEqual({ kind: '3d', mode: 'ion' });
    expect(captureLayerChoice({ googleMapsApiKey: 'g', cesiumIonToken: '' })).toEqual({ kind: '3d', mode: 'flat' });
    expect(captureLayerChoice({ googleMapsApiKey: '', cesiumIonToken: '' })).toEqual({ kind: '3d', mode: 'flat' });
  });
});
