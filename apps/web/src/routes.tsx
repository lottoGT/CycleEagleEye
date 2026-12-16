import { lazy, type ComponentType, type LazyExoticComponent } from 'react';

export interface AppRoute {
  /** 路徑樣式，支援 `:param`（見 router.tsx 的 matchPath） */
  path: string;
  component: ComponentType | LazyExoticComponent<ComponentType>;
}

/**
 * 全站路由表。每條工作線在 src/features/<名稱>/ 內開發自己的頁面，
 * 然後在這裡加一行（用 lazy，避免 Cesium 這類大型套件進入首頁的 bundle）。
 *
 * 預定的路徑：
 *   /routes、/routes/:routeId/edit      路線列表與 2D 編輯器（route-planner）
 *   /routes/:routeId/preview            3D 路線預覽（god-eye-3d）
 *   /host、/host/events/:eventId        主辦人後台
 *   /join/:token                        車手加入頁
 *   /ride/:eventId                      車手定位頁
 *   /watch/:token                       觀戰室
 */
export const routes: AppRoute[] = [
  // public：未登入顯示中性首頁；已登入主辦人導到活動列表
  { path: '/', component: lazy(() => import('./features/public/HomePage.js')) },
  { path: '/host', component: lazy(() => import('./features/host/LoginPage.js')) },
  { path: '/host/events', component: lazy(() => import('./features/host/EventListPage.js')) },
  { path: '/host/ride-log', component: lazy(() => import('./features/rideLog/RideLogPage.js')) },
  { path: '/host/settings', component: lazy(() => import('./features/host/HostSettingsPage.js')) },
  // setup：設定精靈（主辦人密碼、API 金鑰）與系統狀態，只限本機
  { path: '/host/setup', component: lazy(() => import('./features/setup/SetupPage.js')) },
  { path: '/host/events/new', component: lazy(() => import('./features/host/EventFormPage.js')) },
  { path: '/host/events/:eventId', component: lazy(() => import('./features/host/EventDetailPage.js')) },
  { path: '/host/events/:eventId/edit', component: lazy(() => import('./features/host/EventFormPage.js')) },
  {
    path: '/host/events/:eventId/replay',
    component: lazy(() => import('./features/spectator/SpectatorPage.js').then((m) => ({ default: m.HostReplayPage }))),
  },
  // 路線列表包進主辦人外框，才有頂部導覽可以回活動
  {
    path: '/routes',
    component: lazy(() =>
      Promise.all([import('./features/route-planner/RouteListPage.js'), import('./features/host/HostShell.js')]).then(
        ([page, shell]) => ({ default: shell.withHostShell(page.default) }),
      ),
    ),
  },
  // strava：從 Strava 匯入路線（只讀取與匯入）
  {
    path: '/routes/strava',
    component: lazy(() =>
      Promise.all([import('./features/strava/StravaImportPage.js'), import('./features/host/HostShell.js')]).then(
        ([page, shell]) => ({ default: shell.withHostShell(page.default) }),
      ),
    ),
  },
  { path: '/routes/new', component: lazy(() => import('./features/route-planner/RouteEditorPage.js')) },
  { path: '/routes/:routeId/edit', component: lazy(() => import('./features/route-planner/RouteEditorPage.js')) },
  // god-eye-3d：3D 路線預覽（開發模式下 /routes/dev-fixture/preview 載入內建的開發用路線）
  { path: '/routes/:routeId/preview', component: lazy(() => import('./features/god-eye/RoutePreviewPage.js')) },
  { path: '/support', component: lazy(() => import('./features/support/SupportPage.js')) },
  // rider-mobile：車手加入頁與騎乘頁
  { path: '/join', component: lazy(() => import('./features/public/IncompleteLinkPage.js')) },
  { path: '/join/:token', component: lazy(() => import('./features/rider/JoinPage.js')) },
  { path: '/ride/:eventId/traccar', component: lazy(() => import('./features/rider/TraccarGuidePage.js')) },
  { path: '/ride/:eventId', component: lazy(() => import('./features/rider/RidePage.js')) },
  // spectator：觀戰室，以及車手與觀戰者用活動憑證看的 3D 路線預覽
  { path: '/watch', component: lazy(() => import('./features/public/IncompleteLinkPage.js')) },
  { path: '/watch/:token', component: lazy(() => import('./features/spectator/SpectatorPage.js')) },
  { path: '/watch/:token/preview', component: lazy(() => import('./features/spectator/EventRoutePreviewPage.js')) },
  { path: '/ride/:eventId/preview', component: lazy(() => import('./features/spectator/EventRoutePreviewPage.js')) },
  // recap：活動回顧動畫播放器（車手個人版、觀戰團體版、主辦人含 ?riderId= 切換）
  {
    path: '/ride/:eventId/recap',
    component: lazy(() => import('./features/recap/player/RecapPage.js').then((m) => ({ default: m.RiderRecapPage }))),
  },
  {
    path: '/watch/:token/recap',
    component: lazy(() =>
      import('./features/recap/player/RecapPage.js').then((m) => ({ default: m.SpectatorRecapPage })),
    ),
  },
  {
    path: '/host/events/:eventId/recap',
    component: lazy(() => import('./features/recap/player/RecapPage.js').then((m) => ({ default: m.HostRecapPage }))),
  },
];
