import type { Route } from '@cgel/shared';

/** 房間取得活動路線的介面。正式環境由 createServices 接到 RouteStore；測試用 staticRoutes 或 noRoutes。 */
export interface RouteProvider {
  getRoute(routeId: string): Route | null;
}

export const noRoutes: RouteProvider = { getRoute: () => null };

/** 測試與開發用：固定幾條路線 */
export function staticRoutes(routes: readonly Route[]): RouteProvider {
  const byId = new Map(routes.map((r) => [r.id, r]));
  return { getRoute: (id) => byId.get(id) ?? null };
}
