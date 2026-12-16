import { describe, expect, it } from 'vitest';
import { describeWind, windComponents, windDirectionName, windFeel } from './wind.js';

describe('windComponents', () => {
  it('往北騎遇到北風是逆風', () => {
    const c = windComponents(0, 0, 5);
    expect(c.headwindMps).toBeCloseTo(5);
    expect(c.crosswindMps).toBeCloseTo(0);
    expect(describeWind(c)).toBe('逆風 5.0 m/s');
  });

  it('往北騎遇到南風是順風', () => {
    const c = windComponents(0, 180, 4);
    expect(c.headwindMps).toBeCloseTo(-4);
    expect(describeWind(c)).toBe('順風 4.0 m/s');
  });

  it('往北騎遇到東風是右側風', () => {
    const c = windComponents(0, 90, 3);
    expect(c.crosswindMps).toBeCloseTo(3);
    expect(c.headwindMps).toBeCloseTo(0);
    expect(describeWind(c)).toBe('右側風 3.0 m/s');
    expect(describeWind(windComponents(0, 270, 3))).toBe('左側風 3.0 m/s');
  });

  it('斜向的風拆成兩個分量', () => {
    // 往東騎，東北風（45°）：逆風與左側風各約 0.707 倍
    const c = windComponents(90, 45, 10);
    expect(c.headwindMps).toBeCloseTo(7.07, 1);
    expect(c.crosswindMps).toBeCloseTo(-7.07, 1);
    expect(windFeel(c)).toBe('headwind');
  });

  it('跨越 0° 的角度', () => {
    const c = windComponents(350, 10, 2);
    expect(c.headwindMps).toBeCloseTo(2 * Math.cos((20 * Math.PI) / 180));
  });

  it('風很小時是微風', () => {
    expect(describeWind(windComponents(0, 0, 0.5))).toBe('微風');
  });
});

describe('windDirectionName', () => {
  it('十六方位', () => {
    expect(windDirectionName(0)).toBe('北風');
    expect(windDirectionName(225)).toBe('西南風');
    expect(windDirectionName(359)).toBe('北風');
    expect(windDirectionName(-90)).toBe('西風');
    expect(windDirectionName(67.5)).toBe('東北東風');
  });
});
