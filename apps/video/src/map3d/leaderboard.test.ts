import { describe, expect, it } from 'vitest';
import {
  BOARD_ARRIVAL_EPS_M,
  BOARD_FINISH_TOLERANCE_M,
  BOARD_HYSTERESIS_M,
  BOARD_MAX_LISTED_RIDERS,
  BOARD_PAGE_FADE_SECONDS,
  BOARD_PAGE_SECONDS,
  boardGap,
  boardRowCount,
  computeBoardPageSchedule,
  computeMap3dFinishDurationMs,
  finishedAtOf,
  finishLineOf,
  formatBoardGap,
  formatDistanceGap,
  formatTimeGap,
  pickBoardPageRows,
  pickBoardRows,
  pickPinnedPersonalRow,
  planLeaderboard,
  rankBoard,
  timeAtDistance,
  type BoardRider,
} from './leaderboard.js';
import { MAP3D_FINISH_MS } from './constants.js';

const r = (id: string, distM: number, over: Partial<BoardRider> = {}): BoardRider => ({ id, active: true, distM, finishedAtMs: null, ...over });

describe('rankBoard：排名', () => {
  it('依里程由大到小', () => {
    expect(rankBoard([r('a', 100), r('b', 300), r('c', 200)], [])).toEqual(['b', 'c', 'a']);
  });

  it('已抵達終點的排在最前，依抵達先後（不管里程）', () => {
    const order = rankBoard([r('a', 36_000), r('b', 36_300, { finishedAtMs: 2000 }), r('c', 36_200, { finishedAtMs: 1000 })], []);
    expect(order).toEqual(['c', 'b', 'a']);
  });

  it('完賽依時間，騎乘中依里程，未完成即使原本領先也排最後', () => {
    const riders = [
      r('lost', 999, { incomplete: true }), r('early', 900, { finishedAtMs: 100 }),
      r('back', 500), r('front', 810), r('late', 950, { finishedAtMs: 200 }),
      r('cut', 860, { incomplete: true }),
    ];
    const expected = ['early', 'late', 'front', 'back', 'lost', 'cut'];
    expect(rankBoard(riders, ['lost', 'back', 'front', 'late'])).toEqual(expected);
    expect(rankBoard(riders, [])).toEqual(expected);
  });

  it('被截斷（active = false）的車手不列', () => {
    expect(rankBoard([r('a', 100), r('b', 900, { active: false }), r('c', 50)], [])).toEqual(['a', 'c']);
  });

  it('20 m 遲滯：後面的人超前不到 20 m 維持原順序，超過 20 m 才換位', () => {
    const prev = ['a', 'b'];
    expect(rankBoard([r('a', 1000), r('b', 1000 + BOARD_HYSTERESIS_M)], prev)).toEqual(['a', 'b']);
    expect(rankBoard([r('a', 1000), r('b', 1000 + BOARD_HYSTERESIS_M + 1)], prev)).toEqual(['b', 'a']);
  });

  it('GPS 雜訊來回抖動（差距在 ±15 m 內）不會換位', () => {
    let order = ['a', 'b'];
    for (let i = 0; i < 200; i++) {
      const jitter = (i % 2 === 0 ? 1 : -1) * 15;
      order = rankBoard([r('a', 5000), r('b', 5000 + jitter)], order);
      expect(order).toEqual(['a', 'b']);
    }
  });

  it('連續超前時依序換位，最後排序正確', () => {
    const prev = ['a', 'b', 'c'];
    expect(rankBoard([r('a', 100), r('b', 130), r('c', 400)], prev)).toEqual(['c', 'b', 'a']);
  });

  it('新出現的車手依里程插入；抵達者之後的車手維持原順序', () => {
    expect(rankBoard([r('a', 500), r('b', 300), r('n', 400)], ['a', 'b'])).toEqual(['a', 'n', 'b']);
    // 剛抵達的人移到最前，其餘維持原相對順序
    expect(rankBoard([r('a', 500), r('b', 480), r('c', 36_000, { finishedAtMs: 9 })], ['a', 'b', 'c'])).toEqual(['c', 'a', 'b']);
  });
});

describe('pickBoardRows：每頁最多 6 列、被跟拍對象一定在榜上', () => {
  const order = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7'];
  it('對象在前 6 名：前 6 名', () => {
    expect(pickBoardRows(order, 'p3').map((x) => x.id)).toEqual(['p1', 'p2', 'p3', 'p4', 'p5', 'p6']);
    expect(pickBoardRows(order, null).map((x) => x.rank)).toEqual([1, 2, 3, 4, 5, 6]);
  });
  it('對象排在 6 名外：第 6 列換成他，保留真實名次', () => {
    const rows = pickBoardRows(order, 'p7');
    expect(rows.map((x) => x.id)).toEqual(['p1', 'p2', 'p3', 'p4', 'p5', 'p7']);
    expect(rows[5]).toEqual({ id: 'p7', rank: 7 });
  });
  it('人數不到 6 人：全部列出；對象不在榜上（不在場）：不補他', () => {
    expect(pickBoardRows(['a', 'b'], 'b').map((x) => x.id)).toEqual(['a', 'b']);
    expect(pickBoardRows(['a', 'b'], 'zzz').map((x) => x.id)).toEqual(['a', 'b']);
  });
});

describe('computeBoardPageSchedule & computeMap3dFinishDurationMs：終點段換頁（6、12、30、31 人）', () => {
  const FINISH_START_S = 40;

  it('6 人：一頁全部放得下，騎乘中與終點段皆不換頁且透明度恆為 1，終點段維持預設長度', () => {
    expect(boardRowCount(6)).toBe(6);
    expect(computeMap3dFinishDurationMs(6, 6)).toBe(MAP3D_FINISH_MS);
    for (const t of [0, 20, FINISH_START_S, FINISH_START_S + 1.9, FINISH_START_S + 3.5, FINISH_START_S + 8]) {
      const s = computeBoardPageSchedule(FINISH_START_S, t, 6, 6);
      expect(s).toEqual({
        pageIndex: 0,
        pageNumber: 1,
        pageCount: 1,
        opacity: 1,
        pagingActive: false,
        listedCount: 6,
        totalCount: 6,
        truncated: false,
      });
    }
  });

  it('12 人：騎乘途中不換頁；終點段起每頁停留 2 秒、短淡入淡出 0.3 秒，分 2 頁輪播', () => {
    const p = BOARD_PAGE_SECONDS;
    const half = BOARD_PAGE_FADE_SECONDS * 0.5;
    expect(p).toBe(2);
    expect(BOARD_PAGE_FADE_SECONDS).toBeCloseTo(0.3, 5);
    expect(computeMap3dFinishDurationMs(12, 6)).toBe(MAP3D_FINISH_MS);

    // 騎乘途中：不翻頁
    expect(computeBoardPageSchedule(FINISH_START_S, 10, 12, 6)).toMatchObject({
      pageNumber: 1,
      pageCount: 2,
      opacity: 1,
      pagingActive: false,
      truncated: false,
    });
    expect(computeBoardPageSchedule(FINISH_START_S, FINISH_START_S - 0.01, 12, 6).pagingActive).toBe(false);

    // 終點段第 1 頁進場與停留段滿亮
    expect(computeBoardPageSchedule(FINISH_START_S, FINISH_START_S, 12, 6)).toMatchObject({
      pageNumber: 1,
      pageCount: 2,
      opacity: 1,
      pagingActive: true,
    });
    expect(computeBoardPageSchedule(FINISH_START_S, FINISH_START_S + 1.0, 12, 6)).toMatchObject({
      pageNumber: 1,
      opacity: 1,
      pagingActive: true,
    });
    // 第 1 頁尾端短淡出（0.15 s）
    const fadeOut = computeBoardPageSchedule(FINISH_START_S, FINISH_START_S + p - half * 0.5, 12, 6);
    expect(fadeOut.pageNumber).toBe(1);
    expect(fadeOut.opacity).toBeGreaterThan(0.1);
    expect(fadeOut.opacity).toBeLessThan(0.9);
    // 第 2 頁開頭短淡入（0.15 s）
    const fadeIn = computeBoardPageSchedule(FINISH_START_S, FINISH_START_S + p + half * 0.5, 12, 6);
    expect(fadeIn.pageNumber).toBe(2);
    expect(fadeIn.opacity).toBeGreaterThan(0.1);
    expect(fadeIn.opacity).toBeLessThan(0.9);
    // 第 2 頁停留段滿亮
    expect(computeBoardPageSchedule(FINISH_START_S, FINISH_START_S + p + 1.0, 12, 6)).toMatchObject({
      pageNumber: 2,
      pageCount: 2,
      opacity: 1,
      pagingActive: true,
    });
    // 下一輪回到第 1 頁（開頭淡入）
    const loopBack = computeBoardPageSchedule(FINISH_START_S, FINISH_START_S + p * 2 + half * 0.5, 12, 6);
    expect(loopBack.pageNumber).toBe(1);
    expect(loopBack.opacity).toBeGreaterThan(0.1);
    expect(loopBack.opacity).toBeLessThan(0.9);
  });

  it('30 人：剛好 5 頁（每頁 6 人），終點段延長至 10 秒確保翻完 1/5 到 5/5，不截斷', () => {
    const p = BOARD_PAGE_SECONDS;
    const finishMs = computeMap3dFinishDurationMs(30, 6);
    expect(finishMs).toBe(5 * p * 1000);
    expect(finishMs).toBeGreaterThan(MAP3D_FINISH_MS);

    const pages = [0, 1, 2, 3, 4].map((i) => computeBoardPageSchedule(FINISH_START_S, FINISH_START_S + i * p + 1.0, 30, 6));
    expect(pages.map((s) => `${s.pageNumber}/${s.pageCount}`)).toEqual(['1/5', '2/5', '3/5', '4/5', '5/5']);
    expect(pages.every((s) => s.pagingActive && s.listedCount === 30 && s.totalCount === 30 && !s.truncated && s.opacity === 1)).toBe(true);
  });

  it('31 人：只列前 30 名（5 頁、終點段 10 秒），標記 truncated=true 與 totalCount=31（標示「共 31 人」）', () => {
    expect(computeMap3dFinishDurationMs(31, 6)).toBe(5 * BOARD_PAGE_SECONDS * 1000);
    const s = computeBoardPageSchedule(FINISH_START_S, FINISH_START_S + 1.0, 31, 6);
    expect(s).toEqual({
      pageIndex: 0,
      pageNumber: 1,
      pageCount: 5,
      opacity: 1,
      pagingActive: true,
      listedCount: BOARD_MAX_LISTED_RIDERS,
      totalCount: 31,
      truncated: true,
    });
    const order31 = Array.from({ length: 31 }, (_, i) => `r${i + 1}`);
    const page5 = pickBoardPageRows(order31, 4, 6);
    expect(page5.map((x) => `${x.id}#${x.rank}`)).toEqual(['r25#25', 'r26#26', 'r27#27', 'r28#28', 'r29#29', 'r30#30']);
    // 個人版主角排第 31 名時，在任何一頁都固定顯示他的真實名次 #31
    expect(pickPinnedPersonalRow(order31, page5, 'r31')).toEqual({ id: 'r31', rank: 31 });
  });
});

describe('finishLineOf／finishedAtOf：抵達終點', () => {
  // 資料在終點（36 622 m）前幾百公尺結束，而且兩人停下的位置不同
  const early = { points: [{ t: 0, distM: 0 }, { t: 1000, distM: 36_314 }], trackEndsAt: null };
  const late = { points: [{ t: 0, distM: 0 }, { t: 1100, distM: 36_355 }, { t: 1500, distM: 36_355 }], trackEndsAt: null };
  it('抵達線 = 抵達者共同到得了的里程（最短的最終里程往前 5 m）；沒有人抵達為 null', () => {
    expect(finishLineOf([early, late], 36_622)).toBe(36_314 - BOARD_ARRIVAL_EPS_M);
    expect(finishLineOf([late], 36_622)).toBe(36_355 - BOARD_ARRIVAL_EPS_M);
    expect(finishLineOf([{ points: [{ t: 0, distM: 100 }], trackEndsAt: null }], 36_622)).toBeNull();
    expect(finishLineOf([], 36_622)).toBeNull();
  });
  it('資料在終點前很遠就結束（沒抵達）或被截斷的車手不影響抵達線，也不算抵達', () => {
    const dnf = { points: [{ t: 0, distM: 0 }, { t: 900, distM: 36_622 - BOARD_FINISH_TOLERANCE_M - 1 }], trackEndsAt: null };
    const cut = { points: [{ t: 0, distM: 0 }, { t: 900, distM: 36_600 }], trackEndsAt: 900 };
    const line = finishLineOf([dnf, cut, late], 36_622);
    expect(line).toBe(36_355 - BOARD_ARRIVAL_EPS_M);
    expect(finishedAtOf(dnf, line, 99_999)).toBeNull();
    expect(finishedAtOf(cut, line, 99_999)).toBeNull();
  });
  it('先通過同一條線的先抵達：領先的人即使最後停得比較遠也先抵達，不會因為別人停得早而被排到後面', () => {
    const line = finishLineOf([early, late], 36_622);
    // late 比 early 早到線（t=1090 對 t≈1000？）：這裡 early 在 t≈999.9 到線，late 在 t≈1099 到線 → early 先到
    const a = finishedAtOf(early, line, 99_999)!;
    const b = finishedAtOf(late, line, 99_999)!;
    expect(a).toBeLessThan(b);
    // 反過來：late 走得快、早到線
    const fast = { points: [{ t: 0, distM: 0 }, { t: 800, distM: 36_355 }], trackEndsAt: null };
    const line2 = finishLineOf([early, fast], 36_622);
    expect(finishedAtOf(fast, line2, 99_999)!).toBeLessThan(finishedAtOf(early, line2, 99_999)!);
  });
  it('現在（活動時間）還沒到線不算；影片的活動時間停在最後一點之前（結尾靜止被剪掉）只要到過線就算', () => {
    const line = finishLineOf([late], 36_622);
    expect(finishedAtOf(late, line, 900)).toBeNull();
    expect(finishedAtOf(late, line, 1100)).not.toBeNull();
    expect(finishedAtOf(late, null, 99_999)).toBeNull();
  });
});

describe('差距：時間差優先，算不出才用距離差', () => {
  const leaderTrack = [
    { t: 0, distM: 0 },
    { t: 100_000, distM: 1000 },
    { t: 300_000, distM: 3000 },
  ];
  it('timeAtDistance：內插第一次到達的時間；沒有紀錄回 null', () => {
    expect(timeAtDistance(leaderTrack, 500)).toBe(50_000);
    expect(timeAtDistance(leaderTrack, 2000)).toBe(200_000);
    expect(timeAtDistance(leaderTrack, 3001)).toBeNull();
    expect(timeAtDistance([{ t: 5, distM: 800 }, { t: 9, distM: 900 }], 100)).toBeNull();
    expect(timeAtDistance([{ t: 5, distM: 800 }], 800)).toBe(5);
  });
  it('里程不單調時取第一次到達', () => {
    const pts = [
      { t: 0, distM: 0 },
      { t: 10, distM: 100 },
      { t: 20, distM: 90 },
      { t: 30, distM: 110 },
    ];
    expect(timeAtDistance(pts, 95)).toBeCloseTo(9.5);
  });
  it('第一名經過這位車手目前里程的時刻到現在：+1:23', () => {
    // 第一名 200 s 前（t=100 s）過 1000 m；現在 t=183 s，車手剛到 1000 m → 差 83 s
    const g = boardGap({ leaderTrack, leader: { distM: 2000, finishedAtMs: null }, rider: { distM: 1000, finishedAtMs: null }, nowMs: 183_000 });
    expect(g).toEqual({ kind: 'time', ms: 83_000 });
    expect(formatBoardGap(g)).toBe('+1:23');
  });
  it('第一名的軌跡沒有那段紀錄：退回距離差', () => {
    const g = boardGap({ leaderTrack: [{ t: 0, distM: 1500 }, { t: 10, distM: 1600 }], leader: { distM: 1900, finishedAtMs: null }, rider: { distM: 1000, finishedAtMs: null }, nowMs: 5 });
    expect(g).toEqual({ kind: 'distance', m: 900 });
    expect(formatBoardGap(g)).toBe('−0.9 km'.replace('0.9', '900 m').replace(' km', ''));
  });
  it('兩人都抵達：抵達時間差；已抵達的車手用他抵達的時刻，不會隨影片繼續變大', () => {
    expect(boardGap({ leaderTrack, leader: { distM: 3000, finishedAtMs: 300_000 }, rider: { distM: 2990, finishedAtMs: 312_000 }, nowMs: 999_999 })).toEqual({ kind: 'time', ms: 12_000 });
    const a = boardGap({ leaderTrack, leader: { distM: 3000, finishedAtMs: null }, rider: { distM: 2000, finishedAtMs: 250_000 }, nowMs: 260_000 });
    const b = boardGap({ leaderTrack, leader: { distM: 3000, finishedAtMs: null }, rider: { distM: 2000, finishedAtMs: 250_000 }, nowMs: 290_000 });
    expect(a).toEqual(b);
  });
  it('遲滯造成的「後面的人其實略前」不會出現負值', () => {
    const g = boardGap({ leaderTrack, leader: { distM: 1000, finishedAtMs: null }, rider: { distM: 1010, finishedAtMs: null }, nowMs: 100_000 });
    expect(g.kind).toBe('time');
    if (g.kind === 'time') expect(g.ms).toBe(0);
  });
  it('格式：時間差、超過一小時、距離差（km 一位小數，不到 1 km 用公尺）', () => {
    expect(formatTimeGap(83_400)).toBe('+1:23');
    expect(formatTimeGap(0)).toBe('+0:00');
    expect(formatTimeGap(3_723_000)).toBe('+1:02:03');
    expect(formatDistanceGap(400)).toBe('−400 m');
    expect(formatDistanceGap(1460)).toBe('−1.5 km');
    expect(formatBoardGap({ kind: 'leader' })).toBeNull();
  });
});

describe('planLeaderboard：逐格規劃、名次變動要平滑', () => {
  const fps = 30;
  it('兩人換位：列位置在約 0.4 秒內平滑滑過去，沒有任何一格跳過整列；名次只換一次', () => {
    // a 領先到第 60 格，之後 b 超前 100 m 以上
    const frames = 120;
    const plan = planLeaderboard({
      fromFrame: 0,
      toFrame: frames,
      fps,
      ridersAt: (f) => ({ riders: [r('a', 1000 + f * 5), r('b', f < 60 ? 1000 + f * 5 - 40 : 1000 + f * 5 + 120)], subjectId: 'a' }),
    });
    const slotOf = (f: number, id: string) => plan[f]!.rows.find((x) => x.id === id)!.slot;
    expect(plan[10]!.order).toEqual(['a', 'b']);
    expect(plan[119]!.order).toEqual(['b', 'a']);
    let changes = 0;
    for (let f = 1; f < frames; f++) if (plan[f]!.order.join() !== plan[f - 1]!.order.join()) changes++;
    expect(changes).toBe(1);
    // a 的列位置：從 0 平滑到 1，每格移動 < 0.25 列（不是瞬間跳），0.4 秒（12 格）後已到 95% 以上
    let maxStep = 0;
    for (let f = 1; f < frames; f++) maxStep = Math.max(maxStep, Math.abs(slotOf(f, 'a') - slotOf(f - 1, 'a')));
    expect(maxStep).toBeLessThan(0.25);
    expect(maxStep).toBeGreaterThan(0.05);
    expect(slotOf(60 + 3, 'a')).toBeGreaterThan(0.1);
    expect(slotOf(60 + 3, 'a')).toBeLessThan(0.9);
    expect(slotOf(60 + 14, 'a')).toBeGreaterThan(0.95);
    expect(slotOf(119, 'b')).toBe(0);
  });

  it('GPS 雜訊（±15 m）下整段不換位', () => {
    const plan = planLeaderboard({
      fromFrame: 0,
      toFrame: 300,
      fps,
      ridersAt: (f) => ({ riders: [r('a', 2000 + f), r('b', 2000 + f + (f % 2 === 0 ? 15 : -15))], subjectId: null }),
    });
    // 第一格依里程插入的順序之後一直維持，每個人的列位置整段不動
    expect(new Set(plan.map((p) => p.order.join())).size).toBe(1);
    const first = plan[0]!.order;
    expect(plan.every((p) => p.rows.every((x) => x.slot === first.indexOf(x.id)))).toBe(true);
  });

  it('騎乘途中固定 6 列不換頁、主角固定可見；進入終點段後 12 人每 2 秒翻頁輪播 1/2 ↔ 2/2', () => {
    const ids6 = Array.from({ length: 6 }, (_, i) => `r${i + 1}`);
    const plan6 = planLeaderboard({
      fromFrame: 0,
      toFrame: 300,
      fps,
      finishStartFrame: 150,
      ridersAt: () => ({ riders: ids6.map((id, i) => r(id, 10_000 - i * 100)), subjectId: 'r1' }),
    });
    expect(plan6[10]!.pagingActive).toBe(false);
    expect(plan6[250]!.pagingActive).toBe(false);
    expect(plan6[250]!.rows.map((x) => x.id)).toEqual(ids6);

    const ids12 = Array.from({ length: 12 }, (_, i) => `r${i + 1}`);
    const finishStartFrame = 180; // 6 s 起進入終點段
    const plan12 = planLeaderboard({
      fromFrame: 0,
      toFrame: finishStartFrame + Math.round((BOARD_PAGE_SECONDS * 2 + 1) * fps),
      fps,
      finishStartFrame,
      ridersAt: () => ({ riders: ids12.map((id, i) => r(id, 10_000 - i * 100)), subjectId: 'r9' }),
    });
    // 騎乘途中：不換頁，前 5 名＋第 6 列保留被跟拍對象 r9#9
    const duringRide = plan12[120]!;
    expect(duringRide.pagingActive).toBe(false);
    expect(duringRide.pageOpacity).toBe(1);
    expect(duringRide.rows.filter((x) => x.opacity > 0.5).map((x) => `${x.id}#${x.rank}`)).toEqual([
      'r1#1',
      'r2#2',
      'r3#3',
      'r4#4',
      'r5#5',
      'r9#9',
    ]);
    // 終點段第 1 頁（r1..r6）與第 2 頁（r7..r12）
    const p1Mid = plan12[finishStartFrame + Math.round(1.0 * fps)]!;
    const p2Mid = plan12[finishStartFrame + Math.round((BOARD_PAGE_SECONDS + 1.0) * fps)]!;
    expect(p1Mid.pagingActive).toBe(true);
    expect(p1Mid.pageNumber).toBe(1);
    expect(p1Mid.pageCount).toBe(2);
    expect(p1Mid.rows.filter((x) => x.opacity > 0.5).map((x) => `${x.id}#${x.rank}`)).toEqual(['r1#1', 'r2#2', 'r3#3', 'r4#4', 'r5#5', 'r6#6']);
    expect(p2Mid.pagingActive).toBe(true);
    expect(p2Mid.pageNumber).toBe(2);
    expect(p2Mid.rows.map((x) => `${x.id}#${x.rank}`)).toEqual(['r7#7', 'r8#8', 'r9#9', 'r10#10', 'r11#11', 'r12#12']);
    expect(p2Mid.rows.every((x) => x.opacity === 1 && Number.isInteger(x.slot))).toBe(true);
  });

  it('個人版主角：騎乘途中照舊固定在榜上；終點段換頁時不在當前頁則固定顯示於 pinnedRow（含第 31 名）', () => {
    const ids12 = Array.from({ length: 12 }, (_, i) => `p${i + 1}`);
    const finishStartFrame = 90;
    const plan = planLeaderboard({
      fromFrame: 0,
      toFrame: finishStartFrame + Math.round((BOARD_PAGE_SECONDS + 1.5) * fps),
      fps,
      personalRiderId: 'p9',
      finishStartFrame,
      ridersAt: () => ({ riders: ids12.map((id, i) => r(id, 10_000 - i * 100)), subjectId: 'p9' }),
    });
    // 騎乘途中：主角直接在第 6 列，pinnedRow 為 null
    const rideFrame = plan[60]!;
    expect(rideFrame.pagingActive).toBe(false);
    expect(rideFrame.pinnedRow).toBeNull();
    expect(rideFrame.rows.some((x) => x.id === 'p9' && x.rank === 9)).toBe(true);
    // 終點段第 1 頁：主角不在 1..6，固定顯示在 pinnedRow
    const onPage1 = plan[finishStartFrame + Math.round(1.0 * fps)]!;
    expect(onPage1.pagingActive).toBe(true);
    expect(onPage1.pageNumber).toBe(1);
    expect(onPage1.pinnedRow).toEqual({ id: 'p9', rank: 9 });
    // 終點段第 2 頁：主角在 7..12，pinnedRow 隱藏避免重複
    const onPage2 = plan[finishStartFrame + Math.round((BOARD_PAGE_SECONDS + 1.0) * fps)]!;
    expect(onPage2.pageNumber).toBe(2);
    expect(onPage2.rows.some((x) => x.id === 'p9' && x.rank === 9)).toBe(true);
    expect(onPage2.pinnedRow).toBeNull();

    // 31 人活動終點段：只列前 30 名、truncated=true、第 31 名主角仍固定看得到 #31
    const ids31 = Array.from({ length: 31 }, (_, i) => `u${i + 1}`);
    const plan31 = planLeaderboard({
      fromFrame: 0,
      toFrame: 90,
      fps,
      personalRiderId: 'u31',
      finishStartFrame: 30,
      ridersAt: () => ({ riders: ids31.map((id, i) => r(id, 20_000 - i * 100)), subjectId: 'u31' }),
    });
    expect(plan31[60]!.pagingActive).toBe(true);
    expect(plan31[60]!.truncated).toBe(true);
    expect(plan31[60]!.totalCount).toBe(31);
    expect(plan31[60]!.pageCount).toBe(5);
    expect(plan31[60]!.pinnedRow).toEqual({ id: 'u31', rank: 31 });
  });

  it('進榜的人在自己的列位置原地淡入（不從別處滑來）；出榜的人原地淡出後移除', () => {
    const plan = planLeaderboard({
      fromFrame: 0,
      toFrame: 90,
      fps,
      ridersAt: (f) => ({ riders: [r('a', 500), r('b', 400), ...(f >= 30 ? [r('c', 300)] : [])], subjectId: null }),
    });
    const c31 = plan[31]!.rows.find((x) => x.id === 'c')!;
    expect(c31.slot).toBe(2);
    expect(c31.opacity).toBeGreaterThan(0);
    expect(c31.opacity).toBeLessThan(0.6);
    expect(plan[89]!.rows.find((x) => x.id === 'c')!.opacity).toBeGreaterThan(0.99);
    const gone = planLeaderboard({
      fromFrame: 0,
      toFrame: 90,
      fps,
      ridersAt: (f) => ({ riders: [r('a', 500), r('b', 400, { active: f < 30 })], subjectId: null }),
    });
    expect(gone[89]!.rows.map((x) => x.id)).toEqual(['a']);
  });

  it('只有 1 位車手：單列', () => {
    const plan = planLeaderboard({ fromFrame: 0, toFrame: 5, fps, ridersAt: () => ({ riders: [r('solo', 1)], subjectId: 'solo' }) });
    expect(plan[4]!.rows).toHaveLength(1);
    expect(plan[4]!.rows[0]!.rank).toBe(1);
  });

  it('已抵達者在前：抵達的瞬間移到最前（平滑）', () => {
    const plan = planLeaderboard({
      fromFrame: 0,
      toFrame: 60,
      fps,
      ridersAt: (f) => ({ riders: [r('a', 36_000), r('b', 35_900, f >= 20 ? { distM: 36_300, finishedAtMs: 5 } : {})], subjectId: null }),
    });
    expect(plan[10]!.order).toEqual(['a', 'b']);
    expect(plan[59]!.order).toEqual(['b', 'a']);
  });
});
