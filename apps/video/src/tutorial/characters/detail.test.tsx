import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { CharacterDetail, useCharacterDetail } from './detail.js';

function SphereSegments() {
  return <span>{useCharacterDetail().sphere.join('×')}</span>;
}

it('只有指定的遠景使用較低球面精度，推近時回到預設精度', () => {
  const close = renderToStaticMarkup(<SphereSegments />);
  expect(close).toContain('32×24');
  expect(renderToStaticMarkup(<CharacterDetail distant><SphereSegments /></CharacterDetail>)).toContain('20×14');
  expect(renderToStaticMarkup(<CharacterDetail distant={false}><SphereSegments /></CharacterDetail>)).toBe(close);
});
