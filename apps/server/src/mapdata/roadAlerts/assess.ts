/**
 * 使用 Gemini Decision 1 判讀 TDX 即時事件與新聞。
 * - 只判讀 live（tdx-event-* 與 tdx-news-*），固定管制表（fixed）不判讀
 * - 只送出公開資料（事件文字、道路與里程、路線經過的道路名稱清單），絕不送路線座標、車手資料或活動資訊
 * - 失敗或未啟用時回 null，不影響主流程
 */
import type { RoadAlert, RoadAlertAiAssessment } from '@cgel/shared';
import type { DecisionAnswer, DecisionQuestion, DecisionsClient } from '../../ai/decisions.js';
import { Semaphore } from '../http.js';

const AI_ASSESS_CONCURRENCY = 5;

export interface RoadAlertPublicInput {
  routeRoads: string[];
  alert: {
    type: 'news' | 'live_event';
    road: string;
    mileageRange: string | null;
    category: string | null;
    title: string;
    description: string;
    scheduleSummary: string;
  };
}

export function isNewsAlert(alert: Pick<RoadAlert, 'kind' | 'id'>): boolean {
  return alert.kind === 'live' && alert.id.startsWith('tdx-news-');
}

export function buildRoadAlertDecisionPayload(
  alert: Pick<RoadAlert, 'kind' | 'id' | 'road' | 'mileageRange' | 'eventCategory' | 'title' | 'description' | 'schedule'>,
  routeRoads: readonly string[],
): {
  input: string;
  questions: Record<string, DecisionQuestion>;
  isNews: boolean;
} {
  const isNews = isNewsAlert(alert);
  const publicPayload: RoadAlertPublicInput = {
    routeRoads: [...routeRoads],
    alert: {
      type: isNews ? 'news' : 'live_event',
      road: alert.road,
      mileageRange: alert.mileageRange,
      category: alert.eventCategory ?? null,
      title: alert.title,
      description: alert.description,
      scheduleSummary: alert.schedule.summary,
    },
  };

  if (isNews) {
    return {
      isNews: true,
      input: JSON.stringify(publicPayload),
      questions: {
        relevant: {
          type: 'noul',
          instructions: '這則交通最新消息是否與路線經過的道路（routeRoads）或單車騎乘路段實質相關？',
          criteria: {
            true_description: '消息內容提及路線經過的道路、路段施工、封閉、交管或會影響該路段通行的路況。',
            false_description: '消息屬於國道高速公路、其他無關縣市或道路、純活動宣導，或僅因部分字詞巧合而與路線無關。',
          },
        },
        on_route: {
          type: 'noul',
          instructions: '根據路線經過的道路清單（routeRoads）與消息內容，這則消息描述的路況是否確實位在路線經過的道路上？',
          criteria: {
            true_description: '消息描述的道路與路段符合 routeRoads 經過的道路範圍。',
            false_description: '消息位於其他縣市、國道或不在 routeRoads 中的道路。',
          },
        },
        affects_cycling: {
          type: 'noul',
          instructions: '這則交通最新消息所描述的狀況是否會影響公路車或自行車通行？',
          criteria: {
            true_description: '省道、縣市道或山區道路封閉、施工、落石、管制或路面危險。',
            false_description: '國道汽車管制（自行車本就禁止上國道）、純交通宣導，或明確註明機慢車／自行車不受影響。',
          },
        },
      },
    };
  }

  return {
    isNews: false,
    input: JSON.stringify(publicPayload),
    questions: {
      on_route: {
        type: 'noul',
        instructions: '根據路線經過的道路清單（routeRoads）與事件文字（道路、里程與地點描述），這筆事件是否確實發生在這條路線經過的道路上？',
        criteria: {
          true_description: '事件道路與文字描述地點符合 routeRoads 經過的道路，且無明顯跨縣市錯置矛盾。',
          false_description: '事件實際位於其他縣市、國道或非路線經過之道路，或文字描述縣市與道路不符。',
        },
      },
      affects_cycling: {
        type: 'noul',
        instructions: '這筆道路事件是否會影響公路車或自行車騎士的通行安全或路線暢通？',
        criteria: {
          true_description: '省道、縣市道或一般道路的封閉、坍方、落石、施工佔道、單線雙向管制或積水。',
          false_description: '國道／高速公路上的事故或施工（自行車不可行駛）、純高架快車道事件，或明確說明機慢車／自行車不受限制。',
        },
      },
    },
  };
}

function clampProb(ans: DecisionAnswer | undefined): number | null {
  if (!ans || ans.type !== 'noul' || !Number.isFinite(ans.noul)) return null;
  return Math.max(0, Math.min(1, Math.round(ans.noul * 1000) / 1000));
}

export async function assessSingleAlert(
  decisions: DecisionsClient,
  alert: RoadAlert,
  routeRoads: readonly string[],
): Promise<RoadAlertAiAssessment | null> {
  if (alert.kind !== 'live') return null;
  const { input, questions, isNews } = buildRoadAlertDecisionPayload(alert, routeRoads);
  const res = await decisions.evaluate({ input, questions });
  if (!res) return null;

  const onRouteProb = clampProb(res.answers.on_route);
  const affectsCyclingProb = clampProb(res.answers.affects_cycling);
  if (isNews) {
    const relevantProb = clampProb(res.answers.relevant);
    if (onRouteProb === null && affectsCyclingProb === null && relevantProb === null) return null;
    return {
      onRouteProb,
      affectsCyclingProb,
      relevantProb,
      model: 'gemini-decision-1',
    };
  }

  if (onRouteProb === null && affectsCyclingProb === null) return null;
  return {
    onRouteProb,
    affectsCyclingProb,
    model: 'gemini-decision-1',
  };
}

export async function assessRoadAlerts(
  decisions: DecisionsClient | null | undefined,
  alerts: readonly RoadAlert[],
  routeRoads: readonly string[],
): Promise<RoadAlert[]> {
  if (!decisions?.enabled || alerts.length === 0) return [...alerts];
  const sem = new Semaphore(AI_ASSESS_CONCURRENCY);
  return Promise.all(
    alerts.map(async (alert) => {
      if (alert.kind !== 'live') return alert;
      const aiAssessment = await sem.run(() => assessSingleAlert(decisions, alert, routeRoads));
      return aiAssessment ? { ...alert, aiAssessment } : alert;
    }),
  );
}
