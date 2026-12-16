import { navigate } from '../../router.js';
import { isUnauthorized } from './api.js';

/** 本次頁面載入內已知的主辦人登入狀態，避免每換一頁就問一次伺服器；null = 還不知道 */
let knownHost: boolean | null = null;

export const getKnownHost = () => knownHost;
export const setKnownHost = (value: boolean | null) => {
  knownHost = value;
};

/** session 過期（例如伺服器重新啟動）時回登入頁；回傳 true 表示已處理 */
export function redirectIfUnauthorized(err: unknown): boolean {
  if (!isUnauthorized(err)) return false;
  knownHost = null;
  navigate('/host', { replace: true });
  return true;
}
