import fs from 'node:fs';
import path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { matchPath } from '../../router.js';
import { routes } from '../../routes.js';
import { NeutralHomeView } from './HomePage.js';
import { IncompleteLinkView } from './IncompleteLinkPage.js';

function findRoute(pathname: string) {
  return routes.find((r) => matchPath(r.path, pathname) !== null)?.path ?? null;
}

describe('public pages and routes', () => {
  it('renders neutral home without any host login link', () => {
    const html = renderToStaticMarkup(<NeutralHomeView />);
    expect(html).toContain('CycleEagleEye');
    expect(html).toContain('請使用主辦人提供的邀請連結或觀戰連結');
    expect(html).not.toContain('/host');
    expect(html).not.toContain('主辦人登入');
  });

  it('renders incomplete link view without any host link', () => {
    const html = renderToStaticMarkup(<IncompleteLinkView />);
    expect(html).toContain('連結不完整，請向主辦人索取完整連結');
    expect(html).not.toContain('/host');
  });

  it('matches /watch, /watch/, /join, /join/ to incomplete link routes while leaving unknown paths unmatched', () => {
    expect(findRoute('/')).toBe('/');
    expect(findRoute('/host')).toBe('/host');
    expect(findRoute('/watch')).toBe('/watch');
    expect(findRoute('/watch/')).toBe('/watch');
    expect(findRoute('/join')).toBe('/join');
    expect(findRoute('/join/')).toBe('/join');
    expect(findRoute('/watch/abc123')).toBe('/watch/:token');
    expect(findRoute('/join/abc123')).toBe('/join/:token');
    expect(findRoute('/nonexistent')).toBeNull();
    expect(findRoute('/watch/abc/unknown')).toBeNull();
  });

  it('includes noindex robots meta tag in index.html', () => {
    const html = fs.readFileSync(path.resolve(import.meta.dirname, '../../../index.html'), 'utf8');
    expect(html).toContain('<meta name="robots" content="noindex"');
  });
});
