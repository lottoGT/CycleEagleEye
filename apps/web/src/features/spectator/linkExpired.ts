import { ApiRequestError } from '../route-planner/api.js';

export const LINK_EXPIRED_TITLE = '連結已過期';
export const LINK_EXPIRED_BODY = '這個連結已經過期，請向主辦人索取新的連結或請主辦人重新開放。';

export function isLinkExpiredError(err: unknown): boolean {
  return err instanceof ApiRequestError && (err.status === 410 || err.code === 'link_expired');
}
