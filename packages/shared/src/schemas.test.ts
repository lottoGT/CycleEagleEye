import { describe, expect, it } from 'vitest';
import { CreateEventRequest, RideEvent, UpdateEventRequest } from './schemas.js';

const baseCreate = {
  title: '週六北宜晨騎',
  description: '慢慢騎',
  rules: ['戴安全帽'],
  meetingPoint: '新店捷運站 2 號出口',
  startsAt: 1_763_190_000_000,
  endsAt: 1_763_204_400_000,
  routeId: null,
};

const baseEvent = {
  id: 'ev-legacy',
  ...baseCreate,
  region: 'TW' as const,
  maxRiders: 200,
  status: 'scheduled' as const,
  createdAt: 1_763_100_000_000,
};

describe('event meetingPoint schemas', () => {
  it('rejects empty and whitespace-only meetingPoint on CreateEventRequest', () => {
    expect(CreateEventRequest.safeParse({ ...baseCreate, meetingPoint: '' }).success).toBe(false);
    expect(CreateEventRequest.safeParse({ ...baseCreate, meetingPoint: '   \t\n ' }).success).toBe(false);
  });

  it('accepts and trims valid meetingPoint and enforces 120-char max', () => {
    const parsed = CreateEventRequest.parse({ ...baseCreate, meetingPoint: '  新店捷運站 2 號出口  ' });
    expect(parsed.meetingPoint).toBe('新店捷運站 2 號出口');

    const exactly120 = '站'.repeat(120);
    expect(CreateEventRequest.safeParse({ ...baseCreate, meetingPoint: `  ${exactly120}  ` }).success).toBe(true);
    expect(CreateEventRequest.safeParse({ ...baseCreate, meetingPoint: '站'.repeat(121) }).success).toBe(false);
  });

  it('allows omitting meetingPoint on UpdateEventRequest while rejecting blank values when present', () => {
    expect(UpdateEventRequest.safeParse({ title: '只改標題' }).success).toBe(true);
    expect(UpdateEventRequest.safeParse({ meetingPoint: '' }).success).toBe(false);
    expect(UpdateEventRequest.safeParse({ meetingPoint: '   ' }).success).toBe(false);
    expect(UpdateEventRequest.parse({ meetingPoint: '  劍潭站  ' }).meetingPoint).toBe('劍潭站');
  });

  it('keeps RideEvent permissive so legacy events with empty meetingPoint still parse', () => {
    const parsed = RideEvent.parse({ ...baseEvent, meetingPoint: '' });
    expect(parsed.meetingPoint).toBe('');
  });
});
