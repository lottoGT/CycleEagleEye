import { withCumulativeDistance, type RoutePoint } from '@cgel/shared';
import type { TdxLiveEventRow, TdxNewsRow } from './tdxLive.js';

// 依回報重建台中港附近約 32 km 的往返路線，非使用者的實際軌跡。
export const portPoints: RoutePoint[] = withCumulativeDistance([
  { lat: 24.245, lng: 120.518 },
  { lat: 24.221, lng: 120.506 },
  { lat: 24.1967, lng: 120.495 },
  { lat: 24.1929, lng: 120.507 },
  { lat: 24.196, lng: 120.51 },
  { lat: 24.216, lng: 120.519 },
  { lat: 24.23, lng: 120.527 },
  { lat: 24.2418, lng: 120.5327 },
  { lat: 24.2718, lng: 120.5456 },
  { lat: 24.29, lng: 120.554 },
  { lat: 24.31, lng: 120.56 },
  { lat: 24.32148, lng: 120.566227 },
  { lat: 24.3185, lng: 120.552 },
  { lat: 24.309, lng: 120.549 },
  { lat: 24.29, lng: 120.538 },
  { lat: 24.269, lng: 120.525 },
  { lat: 24.2551, lng: 120.519 },
]).map((p) => ({ ...p, eleM: null, gradePct: 0 }));

export const portEvents: TdxLiveEventRow[] = [
  {
    EventID: 'pingtung',
    EventTitle: '台17線 260K+088～262K+810 施工',
    Location: { Other: '屏東縣林邊鄉' },
    Positions: 'POINT(120.51 22.435)',
    EventType: 2,
  },
  {
    EventID: 'on-route',
    EventTitle: '台61線 147K 施工',
    // 2026-12-13 TDX 台61線北向 147K 清水平面路段，取至小數第六位。
    Positions: 'POINT(120.566227 24.321480)',
    EventType: 2,
  },
  {
    EventID: 'near',
    EventTitle: '台17線 5K～11K 路面施工',
    Positions: 'POINT(120.566227 24.3664)',
    EventType: 2,
  },
  { EventID: 'unknown', EventTitle: '台17線施工' },
  { EventID: 'mileage-only', EventTitle: '台17線 260K～262K 施工' },
];

export const portNews: TdxNewsRow[] = [
  { NewsID: '139', Title: '台17線雙向139K+700至141K+500及北上144K+900至143K+650舉辦「2026南鯤鯓馬拉松」活動' },
  { NewsID: '120', Title: '台17線雙向 120K+340至121K+315東石南橋改建工程。' },
  { NewsID: 'far', Title: '台17線施工', Description: '屏東縣林邊鄉路段' },
  { NewsID: 'other-road', Title: '臺中市台12線施工' },
  { NewsID: 'local', Title: '台17線施工公告', Description: '台中市梧棲區路段' },
];

// 2026-12-13 TDX LiveEvent/Highway 實測：舊規則在上方路線命中的 10 筆公開施工公告。
// 同區間有不同工項或日期，保留原描述、座標與結構化里程（可能和內文不一致）。
export const portHighwayEvents: TdxLiveEventRow[] = [
  {
    EventID: 'A15030000H_001-01-11512130019', EventTitle: '施工', EventType: 2,
    Description: '台61線雙向85K+829至130K+956崎頂至房裡路段，自115年12月13日當日7時30分起至12時止，於內外車道進行道路巡查及坑洞緊急修補作業，採移動性施工，請注意路況並小心駕駛。',
    Positions: 'POINT (120.635316757781 24.4367082589505)',
    Location: { FreeExpressHighway: { Road: '台61', Direction: '雙向', StartKM: '86K+829', EndKM: '86K+829' } },
    EffectiveTime: '2026-12-13T06:32:00+08:00',
  },
  {
    EventID: 'A15030000H_001-01-11512130018', EventTitle: '施工', EventType: 2,
    Description: '台61線雙向85K+829至130K+956崎頂至房裡路段，自115年12月13日當日7時50分起至17時止，於內車道進行垃圾撿拾作業，採移動性施工，請注意路況並小心駕駛。',
    Positions: 'POINT (120.635316757781 24.4367082589505)',
    Location: { FreeExpressHighway: { Road: '台61', Direction: '雙向', StartKM: '86K+829', EndKM: '86K+829' } },
    EffectiveTime: '2026-12-13T06:31:00+08:00',
  },
  {
    EventID: 'A15030000H_001-01-11512130016', EventTitle: '施工', EventType: 2,
    Description: '台61線雙向85K+829至130K+956崎頂至房裡路段，自115年12月13日當日9時30分起至14時止，於外側車道進行管線巡查施工，採移動性施工，請注意路況並小心駕駛。',
    Positions: 'POINT (120.635316757781 24.4367082589505)',
    Location: { FreeExpressHighway: { Road: '台61', Direction: '雙向', StartKM: '86K+829', EndKM: '86K+829' } },
    EffectiveTime: '2026-12-13T06:30:00+08:00',
  },
  {
    EventID: 'A15030000H_001-01-11512130022', EventTitle: '施工', EventType: 2,
    Description: '台61線雙向130K+860至163K+508房裡至伸港路段，自115年12月13日當日8時起至20時止，於外側車道進行垃圾撿拾工作，採移動性施工，請注意路況並小心駕駛。',
    Positions: 'POINT (120.49534915237 24.1865441325197)',
    Location: { FreeExpressHighway: { Road: '台61', Direction: '雙向', StartKM: '131K+860', EndKM: '131K+860' } },
    EffectiveTime: '2026-12-13T06:33:00+08:00',
  },
  {
    EventID: 'A15030000H_001-01-11512130021', EventTitle: '施工', EventType: 2,
    Description: '台61線雙向130K+860至163K+508房裡至伸港路段，自115年12月13日當日8時起至17時止，於外車道進行道路巡查及坑洞修補工程，採移動性施工，請注意路況並小心駕駛。',
    Positions: 'POINT (120.49534915237 24.1865441325197)',
    Location: { FreeExpressHighway: { Road: '台61', Direction: '雙向', StartKM: '131K+860', EndKM: '131K+860' } },
    EffectiveTime: '2026-12-13T06:32:00+08:00',
  },
  {
    EventID: 'A15030000H_001-01-11512120218', EventTitle: '施工', EventType: 2,
    Description: '台61線北向147K至146K+500清水平面路段，自115年12月13日當日9時30分起至17時止，於內車道進行橋梁排水管更換，依施作位置現況管制或封閉車道，請注意路況並小心駕駛。',
    Positions: 'POINT (120.566226697168 24.3214796880701)',
    Location: { FreeExpressHighway: { Road: '台61', Direction: '北向', StartKM: '147K+000', EndKM: '147K+500' } },
    EffectiveTime: '2026-12-12T19:33:00+08:00',
  },
  {
    EventID: 'A15030000H_001-01-11512120215', EventTitle: '施工', EventType: 2,
    Description: '台61線雙向176K+600至177K+700鹿港平面路段，自115年12月13日當日8時起至17時30分止，於橋下進行橋梁耐震補強工程，無佔用車道，請注意路況並小心駕駛。',
    Positions: 'POINT (120.430740468724 24.0915104274851)',
    Location: { FreeExpressHighway: { Road: '台61', Direction: '雙向', StartKM: '177K+600', EndKM: '177K+600' } },
    EffectiveTime: '2026-12-12T18:56:00+08:00',
  },
  {
    EventID: 'A15030000H_001-01-11512120207', EventTitle: '施工', EventType: 2,
    Description: '台61線南向175K+050至176K+550崙尾灣橋路段，自115年12月13日當日9時起至17時止，封閉外車道進行橋梁耐震補強工程，請注意路況並小心駕駛。',
    Positions: 'POINT (120.433952880469 24.1049116693742)',
    Location: { FreeExpressHighway: { Road: '台61', Direction: '南向', StartKM: '175K+000', EndKM: '177K+500' } },
    EffectiveTime: '2026-12-12T18:09:00+08:00',
  },
  {
    EventID: 'A15030000H_001-01-11512100247', EventTitle: '施工', EventType: 2,
    Description: '台61線北向156K至152K梧棲至清水路段，自115年12月19日每日8時起至17時止，封閉北向梧棲出入口匝道、外側車道及外路肩進行路燈汰換工程作業，原欲匯入梧棲匝道之所有車輛，請於150K清水匝道匯入；原欲匯出梧棲匝道之所有車輛，請於龍井157K匝道匯出，行駛橋下平面道路往北行駛，封閉期間請用路人依交維設施改道行駛並注意路況小心駕駛。',
    Positions: 'POINT (120.532691648778 24.2417627799949)',
    Location: { FreeExpressHighway: { Road: '台61', Direction: '北向', StartKM: '156K+000', EndKM: '152K+000' } },
    EffectiveTime: '2026-12-10T19:08:00+08:00',
  },
  {
    EventID: 'A15030000H_001-01-11512010144', EventTitle: '施工', EventType: 2,
    Description: '台61線北向156K至152K梧棲至清水路段，自115年12月6、12、13日每日8時起至17時止，封閉北向梧棲出入口匝道、外側車道及外路肩進行路燈汰換工程作業，原欲匯入梧棲匝道之所有車輛，請於150K清水匝道匯入；原欲匯出梧棲匝道之所有車輛，請於龍井157B匝道匯出，行駛橋下平面道路往北行駛，封閉期間請用路人依交維設施改道行駛並注意路況小心駕駛。',
    Positions: 'POINT (120.545557277779 24.2717823126301)',
    Location: { FreeExpressHighway: { Road: '台61', Direction: '北向', StartKM: '156K+000', EndKM: '152K+000' } },
    EffectiveTime: '2026-12-01T11:49:00+08:00',
  },
];
