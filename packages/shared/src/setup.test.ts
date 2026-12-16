import { describe, expect, it } from 'vitest';
import { safeTailscaleApproveUrl, SystemStatusResponse } from './setup.js';

describe('safeTailscaleApproveUrl', () => {
  it('accepts official login.tailscale.com enable links', () => {
    expect(safeTailscaleApproveUrl('https://login.tailscale.com/f/funnel?node=nDemo123CNTRL')).toBe(
      'https://login.tailscale.com/f/funnel?node=nDemo123CNTRL',
    );
    expect(safeTailscaleApproveUrl('  https://login.tailscale.com/f/serve?node=abc  ')).toBe(
      'https://login.tailscale.com/f/serve?node=abc',
    );
  });

  it('rejects anything that is not exactly https://login.tailscale.com/…', () => {
    for (const bad of [
      'http://login.tailscale.com/f/funnel?node=1',
      'https://login.tailscale.com.evil.example/f/funnel',
      'https://login.tailscale.com@evil.example/f/funnel',
      'https://evil.example/https://login.tailscale.com/',
      'https://user:pw@login.tailscale.com/f/funnel',
      'https://login.tailscale.com:8443/f/funnel',
      'https://LOGIN.tailscale.com/f/funnel',
      'javascript:alert(1)//https://login.tailscale.com/',
      'https://login.tailscale.com/f/funnel?node=1"><script>',
      'https://tailscale.com/f/funnel',
      '',
      null,
      42,
    ]) {
      expect(safeTailscaleApproveUrl(bad), String(bad)).toBeNull();
    }
  });
});

describe('SystemStatusResponse tailscale defaults', () => {
  it('fills backendState and funnelAllowed with null for older servers', () => {
    const parsed = SystemStatusResponse.parse({
      server: { version: '1', commit: null, port: 3300, startedAt: 0 },
      brouter: 'ok',
      osmLocal: 'missing',
      tailscale: { state: 'ok', funnelOn: false, publicUrl: null },
    });
    expect(parsed.tailscale.backendState).toBeNull();
    expect(parsed.tailscale.funnelAllowed).toBeNull();
    expect(parsed.tdxQuota).toBeNull();
  });

  it('parses tdxQuota when provided', () => {
    const parsed = SystemStatusResponse.parse({
      server: { version: '1', commit: null, port: 3300, startedAt: 0 },
      brouter: 'ok',
      osmLocal: 'missing',
      tailscale: { state: 'ok', funnelOn: false, publicUrl: null },
      tdxQuota: {
        enabled: true,
        month: '2026-12',
        calls: 3600,
        bytes: 100 * 1024 * 1024,
        callLimit: 4500,
        byteLimit: 450 * 1024 * 1024,
        callRatio: 0.8,
        byteRatio: 100 / 450,
        warnRatio: 0.8,
        pauseRatio: 0.95,
        warning: true,
        paused: false,
        warningMessage: 'TDX 本月用量已達 80%',
      },
    });
    expect(parsed.tdxQuota?.calls).toBe(3600);
    expect(parsed.tdxQuota?.warning).toBe(true);
  });
});
