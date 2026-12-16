import { describe, expect, it } from 'vitest';
import { matchPath } from './router.js';

describe('matchPath', () => {
  it('matches fixed paths and the root', () => {
    expect(matchPath('/', '/')).toEqual({});
    expect(matchPath('/routes', '/routes/')).toEqual({});
    expect(matchPath('/routes', '/host')).toBeNull();
  });

  it('extracts and decodes params', () => {
    expect(matchPath('/routes/:routeId/edit', '/routes/r_1/edit')).toEqual({ routeId: 'r_1' });
    expect(matchPath('/join/:token', '/join/a%20b')).toEqual({ token: 'a b' });
  });

  it('rejects paths of a different length', () => {
    expect(matchPath('/routes/:routeId', '/routes')).toBeNull();
    expect(matchPath('/routes/:routeId', '/routes/r_1/edit')).toBeNull();
  });
});
