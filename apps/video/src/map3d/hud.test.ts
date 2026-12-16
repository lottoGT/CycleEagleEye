import { describe, expect, it } from 'vitest';
import { RECAP_VIDEO_HEIGHT as H, RECAP_VIDEO_WIDTH as W } from '../painted/constants.js';
import {
  BOARD_MAX_ROWS,
  BOARD_ROW_PITCH_PX,
  BOARD_TOP_PX,
  BOARD_WIDTH_PX,
  DISTRICT_STRIP_HEIGHT_PX,
  DISTRICT_STRIP_MAX_HEIGHT_PX,
  FINISH_BANNER_RECT,
  HUD_SIDE_PX,
  MINI_MAP_SIZE_PX,
  STATS_SCALE,
  boardRect,
  districtStripLayout,
  hudRects,
  miniMapRect,
  profileRect,
  rectsOverlap,
  statsRect,
} from '../shared/hudLayout.js';
import {
  CURSOR_LABEL_FONT,
  CURSOR_LABEL_HEIGHT,
  cursorLabelBox,
  elevationAxis,
  elevationCurveBounds,
  elevationCursorLabel,
  elevationTickBoxes,
  elevationY,
  estimateEm,
  estimateStatsCellWidth,
  pickStatsScale,
  PLOT_BOTTOM,
  PLOT_TOP,
  PLOT_X0,
  PLOT_X1,
  STATS_LABEL_BASE_PX,
  STATS_MIN_LABEL_PX,
  STATS_VALUE_BASE_PX,
} from './hud.js';

describe('HUD 版面幾何', () => {
  it('小地圖邊長不小於 250 px；數據列預設放大約 1.35 倍且標籤最小 ≥ 42 px（720 寬下 28 px）', () => {
    expect(MINI_MAP_SIZE_PX).toBeGreaterThanOrEqual(250);
    expect(STATS_SCALE).toBeCloseTo(1.35, 5);
    expect(STATS_MIN_LABEL_PX).toBeGreaterThanOrEqual(42);
    expect(Math.round(STATS_LABEL_BASE_PX * STATS_SCALE)).toBeGreaterThanOrEqual(42);
    expect(Math.round(STATS_VALUE_BASE_PX * STATS_SCALE)).toBeGreaterThanOrEqual(90);
  });
  it('各面板都在左右安全邊內，且互不重疊（含排行榜與行政區條）', () => {
    const rs = {
      stats: statsRect(W),
      board: boardRect(BOARD_MAX_ROWS)!,
      mini: miniMapRect(W),
      profile: profileRect(W, H),
    };
    for (const r of Object.values(rs)) {
      expect(r.x0).toBeGreaterThanOrEqual(HUD_SIDE_PX);
      expect(r.x1).toBeLessThanOrEqual(W - HUD_SIDE_PX);
    }
    const names = Object.keys(rs) as Array<keyof typeof rs>;
    for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) expect(rectsOverlap(rs[names[i]!], rs[names[j]!])).toBe(false);
  });
  it('排行榜列數決定高度；0 列沒有範圍；頂多佔到畫面上段', () => {
    expect(boardRect(0)).toBeNull();
    expect(BOARD_MAX_ROWS).toBe(6);
    expect(boardRect(2)!.y1 - BOARD_TOP_PX).toBeLessThan(boardRect(BOARD_MAX_ROWS)!.y1 - BOARD_TOP_PX);
    expect(boardRect(9)).toEqual(boardRect(BOARD_MAX_ROWS));
    expect(boardRect(BOARD_MAX_ROWS)!.x1 - boardRect(BOARD_MAX_ROWS)!.x0).toBe(BOARD_WIDTH_PX);
    expect(boardRect(BOARD_MAX_ROWS)!.y1).toBeLessThan(H * 0.36);
    // 換頁頁碼列＋個人版底部固定主角列：仍不與終點橫幅或海拔剖面重疊
    const pagedPersonal = boardRect(BOARD_MAX_ROWS, { hasFooter: true, hasPinned: true })!;
    expect(rectsOverlap(pagedPersonal, FINISH_BANNER_RECT)).toBe(false);
    expect(rectsOverlap(pagedPersonal, profileRect(W, H))).toBe(false);
    expect(rectsOverlap(pagedPersonal, miniMapRect(W))).toBe(false);
    expect(BOARD_ROW_PITCH_PX).toBeGreaterThan(0);
    expect(hudRects(W, H, 0)).toHaveLength(3);
    expect(hudRects(W, H, 3)).toHaveLength(4);
  });
  it('地名條換行變高後：miniMapRect 與 hudRects 跟著長高，且不與終點橫幅或其他 HUD 重疊', () => {
    const oneLine = miniMapRect(W, DISTRICT_STRIP_HEIGHT_PX);
    const twoLine = miniMapRect(W, districtStripLayout('宜蘭縣 南澳鄉').heightPx);
    const maxRect = miniMapRect(W);
    expect(twoLine.y1).toBeGreaterThan(oneLine.y1);
    expect(maxRect.y1).toBeGreaterThanOrEqual(twoLine.y1);
    expect(maxRect.y1 - oneLine.y1).toBe(DISTRICT_STRIP_MAX_HEIGHT_PX - DISTRICT_STRIP_HEIGHT_PX);
    expect(rectsOverlap(maxRect, FINISH_BANNER_RECT)).toBe(false);
    expect(rectsOverlap(maxRect, profileRect(W, H))).toBe(false);
    const dynamicHud = hudRects(W, H, BOARD_MAX_ROWS, districtStripLayout('宜蘭縣 南澳鄉').heightPx);
    expect(dynamicHud.some((r) => r.y1 === twoLine.y1)).toBe(true);
  });
});

describe('上方數據列：2×3 放大後各欄放得下，不拿掉欄位', () => {
  const six = [
    { label: '里程', value: '31.5', unit: 'km' },
    { label: '時間', value: '1:28:06', unit: '' },
    { label: '時速', value: '23', unit: 'km/h' },
    { label: '海拔', value: '9', unit: 'm' },
    { label: '爬升', value: '349', unit: 'm' },
    { label: '功率 估', value: '81', unit: 'W' },
  ];
  it('短途（一小時內）：維持預設倍率 1.35（數值 92 px、標籤 ≥ 42 px）', () => {
    const short = six.map((c) => (c.label === '時間' ? { ...c, value: '47:22' } : c));
    const r = pickStatsScale(short, W);
    expect(r.scale).toBeCloseTo(1.35, 5);
    expect(r.fits).toBe(true);
    expect(r.usedPx).toBeLessThanOrEqual(r.availPx);
  });
  it('11/27 最長的數值（1:47:22、三位數的海拔／爬升／功率）：倍率 ≥ 1.25、欄寬內放得下', () => {
    const worst = [
      { label: '里程', value: '36.6', unit: 'km' },
      { label: '時間', value: '1:47:22', unit: '' },
      { label: '時速', value: '88', unit: 'km/h' },
      { label: '海拔', value: '223', unit: 'm' },
      { label: '爬升', value: '368', unit: 'm' },
      { label: '功率 估', value: '888', unit: 'W' },
    ];
    const r = pickStatsScale(worst, W);
    expect(r.scale).toBeGreaterThanOrEqual(1.25);
    expect(r.scale).toBeLessThanOrEqual(1.35);
    expect(r.fits).toBe(true);
    expect(r.usedPx).toBeLessThanOrEqual(r.availPx);
    expect(pickStatsScale(six, W).scale).toBeGreaterThanOrEqual(1.25);
  });
  it('字很長的極端數值：自動降倍率但不低於下限，也不會超過 1.35', () => {
    const wide = [
      { label: '里程', value: '136.6', unit: 'km' },
      { label: '時間', value: '12:34:56', unit: '' },
      { label: '時速', value: '88', unit: 'km/h' },
      { label: '海拔', value: '2050', unit: 'm' },
      { label: '爬升', value: '2500', unit: 'm' },
      { label: '功率 估', value: '1000', unit: 'W' },
    ];
    const r = pickStatsScale(wide, W);
    expect(r.scale).toBeLessThan(1.35);
    expect(r.scale).toBeGreaterThanOrEqual(1.1);
  });
  it('數值主導寬度時隨倍率線性放大', () => {
    const numOnly = { label: '里程', value: '1234.5', unit: 'km' };
    expect(estimateStatsCellWidth(numOnly, 1.35) / estimateStatsCellWidth(numOnly, 1)).toBeCloseTo(1.35, 2);
  });
});

describe('海拔剖面刻度', () => {
  it('最高與最低刻度取實際值（四捨五入），繪圖範圍至少 10 m', () => {
    const a = elevationAxis(2.4, 222.6)!;
    expect(a.ticks.map((t) => t.label)).toEqual(['223 m', '2 m']);
    expect(a.lo).toBeCloseTo(2.4);
    expect(a.hi).toBeCloseTo(222.6);
    const flat = elevationAxis(100, 103)!;
    expect(flat.hi).toBe(110);
    expect(flat.ticks.map((t) => t.label)).toEqual(['103 m', '100 m']);
    expect(elevationAxis(100, 100)!.ticks.map((t) => t.label)).toEqual(['100 m']);
  });
  it('沒有海拔：不給刻度，不填假值', () => {
    expect(elevationAxis(null, null)).toBeNull();
    expect(elevationAxis(5, null)).toBeNull();
  });
  it('海拔 → y：最高在頂、最低在底，超出範圍夾住', () => {
    const axis = { lo: 0, hi: 200 };
    expect(elevationY(200, axis, 10, 110)).toBe(10);
    expect(elevationY(0, axis, 10, 110)).toBe(110);
    expect(elevationY(100, axis, 10, 110)).toBe(60);
    expect(elevationY(999, axis, 10, 110)).toBe(10);
  });
  it('游標海拔標籤：與數據列同樣四捨五入；沒有海拔就不顯示', () => {
    expect(elevationCursorLabel(202.6, true)).toBe('203 m');
    expect(elevationCursorLabel(null, true)).toBeNull();
    expect(elevationCursorLabel(undefined, true)).toBeNull();
    expect(elevationCursorLabel(120, false)).toBeNull();
  });
  it('游標標籤位置：固定在上方標籤帶，水平夾在繪圖區內；0%、50%、100% 且曲線最高/最低皆不與曲線外框或刻度字相交', () => {
    const curveBox = elevationCurveBounds();
    const axis = elevationAxis(0, 468)!;
    const ticks = elevationTickBoxes(axis);
    const highAxis = elevationAxis(120, 3275)!;
    const highTicks = elevationTickBoxes(highAxis);

    for (const progress of [0, 0.5, 1]) {
      const cursorX = PLOT_X0 + progress * (PLOT_X1 - PLOT_X0);
      for (const eleM of [axis.hi, axis.lo]) {
        const text = elevationCursorLabel(eleM, true)!;
        const labelW = estimateEm(text) * CURSOR_LABEL_FONT + 36;
        const box = cursorLabelBox({ cursorX, labelW, labelH: CURSOR_LABEL_HEIGHT });
        const cursorY = elevationY(eleM, axis, PLOT_TOP, PLOT_BOTTOM);

        expect(box.side).toBe('above');
        expect(box.x0).toBeGreaterThanOrEqual(PLOT_X0);
        expect(box.x1).toBeLessThanOrEqual(PLOT_X1);
        expect(box.stemX).toBeGreaterThanOrEqual(box.x0);
        expect(box.stemX).toBeLessThanOrEqual(box.x1);
        expect(box.y1).toBeLessThan(cursorY);
        expect(rectsOverlap(box, curveBox)).toBe(false);
        for (const t of ticks) expect(rectsOverlap(box, t.box)).toBe(false);
        for (const t of highTicks) expect(rectsOverlap(box, t.box)).toBe(false);
      }
    }

    const left = cursorLabelBox({ cursorX: PLOT_X0, labelW: 140 });
    expect(left.x0).toBe(PLOT_X0);
    const right = cursorLabelBox({ cursorX: PLOT_X1, labelW: 140 });
    expect(right.x1).toBe(PLOT_X1);
  });
});
