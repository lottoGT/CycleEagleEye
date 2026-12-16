import { Suspense } from 'react';
import { ParamsContext, matchPath, usePathname } from './router.js';
import { routes } from './routes.js';

export function App() {
  const pathname = usePathname();

  for (const { path, component: Page } of routes) {
    const params = matchPath(path, pathname);
    if (params) {
      return (
        <ParamsContext.Provider value={params}>
          <Suspense fallback={<p className="shell">載入中…</p>}>
            <Page />
          </Suspense>
        </ParamsContext.Provider>
      );
    }
  }
  return <p className="shell">找不到這個頁面</p>;
}
