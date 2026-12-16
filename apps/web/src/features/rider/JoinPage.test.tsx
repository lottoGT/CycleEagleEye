import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('./PrivacyZonesSection.js', () => ({ JoinEndpointPrivacyCard: () => null }));

import { ApiRequestError } from './api.js';
import { JoinErrorNotice, resolveJoinSubmitError } from './JoinPage.js';

describe('JoinPage error handling', () => {
  it('maps event_full to a dedicated message instead of a generic error', () => {
    const err = new ApiRequestError(409, 'event_full', '活動人數已滿（上限 10 人）');
    const resolved = resolveJoinSubmitError(err, 10);
    expect(resolved).toEqual({
      kind: 'event_full',
      title: '活動人數已滿',
      message: '這場活動已達人數上限（10 人），目前無法新加入。如果你之前已經加入過，請使用「我已經加入過」取回身分。',
    });

    const html = renderToStaticMarkup(<JoinErrorNotice error={resolved} onSwitchToRecover={vi.fn()} />);
    expect(html).toContain('活動人數已滿');
    expect(html).toContain('10 人');
    expect(html).toContain('切換到「我已經加入過」');
    expect(html).not.toContain('伺服器錯誤');
  });

  it('keeps name_taken and ride_ended handling intact', () => {
    const nameTaken = resolveJoinSubmitError(new ApiRequestError(409, 'name_taken', '撞名'), 200);
    expect(nameTaken.kind).toBe('name_taken');

    const ended = resolveJoinSubmitError(new ApiRequestError(409, 'ride_ended', '已結束'), 200);
    expect(ended).toEqual({ kind: 'other', message: '活動已結束，不能再加入。' });
  });
});
