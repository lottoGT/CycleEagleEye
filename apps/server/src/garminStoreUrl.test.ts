import { afterEach, describe, expect, it, vi } from 'vitest';
import { GARMIN_STORE_URL_DEFAULT } from '@cgel/shared';

const original = process.env.GARMIN_STORE_URL;

afterEach(() => {
  if (original === undefined) delete process.env.GARMIN_STORE_URL;
  else process.env.GARMIN_STORE_URL = original;
  vi.resetModules();
});

async function load() {
  vi.resetModules();
  return import('./config.js');
}

describe('garminStoreUrl', () => {
  it('falls back to the official Connect IQ listing when unset', async () => {
    delete process.env.GARMIN_STORE_URL;
    const { publicConfig } = await load();
    expect(publicConfig().garminStoreUrl).toBe(GARMIN_STORE_URL_DEFAULT);
    expect(GARMIN_STORE_URL_DEFAULT).toMatch(/^https:\/\/apps\.garmin\.com\/apps\//);
  });

  it('uses GARMIN_STORE_URL when set, and an explicit empty value hides Garmin', async () => {
    process.env.GARMIN_STORE_URL = 'https://apps.garmin.com/apps/self-hosted';
    expect((await load()).publicConfig().garminStoreUrl).toBe('https://apps.garmin.com/apps/self-hosted');
    process.env.GARMIN_STORE_URL = '';
    expect((await load()).publicConfig().garminStoreUrl).toBe('');
  });
});
