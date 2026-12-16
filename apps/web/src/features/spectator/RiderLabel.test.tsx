import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { formatRiderLabel } from './board.js';
import { rider, state } from './fixtures.js';
import { RiderLabel } from './RiderLabel.js';

function render(speedKph: number | null, sharePower = true, online = true) {
  const who = rider('a', { name: '小晴', sharePower });
  const live = state('a', { online, speedKph, powerW: 210, powerEstimated: true });
  return renderToStaticMarkup(
    <RiderLabel id={who.id} color={who.color} label={formatRiderLabel(who, live, false)} nodes={new Map()} onPick={() => {}} />,
  );
}

describe('RiderLabel', () => {
  it('用原始速度決定樣式，保留車手色與估算標記', () => {
    const html = render(35.01);
    expect(html).toContain('sp-rider-label--sprint');
    expect(html).toContain('border-color:#38bdf8');
    expect(html).toContain('<b>35</b> km/h');
    expect(html).toContain('<b>210</b> W 估');
  });

  it('隱藏功率時省略分隔符與估算標記', () => {
    const html = render(32, false);
    expect(html).toContain('sp-rider-label--fast');
    expect(html).not.toMatch(/210|估|·/);
  });

  it('沒有速度時保留功率，離線只留姓名', () => {
    expect(render(null)).toContain('<b>210</b> W 估');
    expect(render(null)).not.toContain('sp-rider-wind');
    const offline = render(40, true, false);
    expect(offline).toContain('sp-rider-label--normal');
    expect(offline).toContain('小晴');
    expect(offline).not.toContain('sp-rider-stats');
  });
});
