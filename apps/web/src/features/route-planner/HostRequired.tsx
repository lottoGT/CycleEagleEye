import { Link } from '../../router.js';
import './planner.css';

/** 沒有主辦人 session 時顯示。登入頁由主辦人後台工作線提供。 */
export function HostRequired() {
  return (
    <main className="rp-gate">
      <div className="ui-panel rp-gate-card">
        <h1>需要主辦人登入</h1>
        <p>路線規劃只有主辦人可以使用。請先登入主辦人後台，再回到這裡。</p>
        <Link href="/host" className="ui-btn ui-btn-primary">
          前往主辦人後台
        </Link>
      </div>
    </main>
  );
}
