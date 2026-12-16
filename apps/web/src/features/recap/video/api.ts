/**
 * 紀念影片工作 REST API 封裝（車手端與主辦人端共用）。
 * 憑證依身分分別以 Authorization: Bearer（車手）或 same-origin cookie（主辦人）傳遞。
 */
import {
  API,
  CreateRecapVideoRequest,
  RecapVideoJob,
  RecapVideosResponse,
  type RecapVideoTemplate,
} from '@cgel/shared';
import { ApiRequestError } from '../../route-planner/api.js';

export type RecapVideoCredential =
  | { kind: 'rider'; riderToken: string }
  | { kind: 'spectator'; token: string }
  | { kind: 'host' };

function buildVideosUrl(eventId: string, cred: RecapVideoCredential): string {
  const base = API.eventRecapVideos(encodeURIComponent(eventId));
  return cred.kind === 'spectator' ? `${base}?t=${encodeURIComponent(cred.token)}` : base;
}

function buildRequestInit(cred: RecapVideoCredential, init: RequestInit): RequestInit {
  const headers = new Headers(init.headers);
  if (cred.kind === 'rider') {
    headers.set('authorization', `Bearer ${cred.riderToken}`);
  }
  return {
    ...init,
    headers,
    credentials: cred.kind === 'host' ? 'same-origin' : 'omit',
  };
}

async function requestJson(
  path: string,
  init: RequestInit,
): Promise<{ status: number; body: unknown }> {
  let res: Response;
  try {
    res = await fetch(path, init);
  } catch (err) {
    if (init.signal?.aborted) throw err;
    throw new ApiRequestError(0, 'network', '連不上伺服器，請確認網路後再試。');
  }
  const text = await res.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  if (!res.ok) {
    const err = (body as { error?: { code?: string; message?: string; details?: unknown } } | null)?.error;
    throw new ApiRequestError(
      res.status,
      err?.code ?? `http_${res.status}`,
      err?.message ?? `伺服器錯誤（${res.status}）`,
      err?.details,
    );
  }
  return { status: res.status, body };
}

export async function listRecapVideos(
  eventId: string,
  cred: RecapVideoCredential,
  signal?: AbortSignal,
): Promise<RecapVideoJob[]> {
  const { body } = await requestJson(
    buildVideosUrl(eventId, cred),
    buildRequestInit(cred, { method: 'GET', signal }),
  );
  const parsed = RecapVideosResponse.safeParse(body);
  if (!parsed.success) {
    throw new ApiRequestError(200, 'bad_response', '伺服器回傳的影片列表格式不正確');
  }
  return parsed.data.jobs;
}

export async function createRecapVideo(
  eventId: string,
  cred: RecapVideoCredential,
  riderId?: string | null,
  template: RecapVideoTemplate = 'map3d',
  signal?: AbortSignal,
): Promise<{ job: RecapVideoJob; reused: boolean }> {
  if (cred.kind === 'spectator') {
    throw new ApiRequestError(403, 'forbidden', '觀戰者不能產生影片');
  }
  const payload: CreateRecapVideoRequest =
    cred.kind === 'host'
      ? { template, riderId: riderId ?? null }
      : { template };
  const { status, body } = await requestJson(
    API.eventRecapVideos(encodeURIComponent(eventId)),
    buildRequestInit(cred, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal,
    }),
  );
  const parsed = RecapVideoJob.safeParse(body);
  if (!parsed.success) {
    throw new ApiRequestError(200, 'bad_response', '伺服器回傳的影片工作格式不正確');
  }
  return { job: parsed.data, reused: status === 200 };
}

/** 取消影片工作（只有主辦人）：等待地圖資料、排隊或產生中的工作 */
export async function cancelRecapVideo(
  eventId: string,
  jobId: string,
  cred: RecapVideoCredential,
  signal?: AbortSignal,
): Promise<RecapVideoJob> {
  if (cred.kind !== 'host') {
    throw new ApiRequestError(403, 'forbidden', '只有主辦人可以取消影片');
  }
  const { body } = await requestJson(
    API.eventRecapVideoCancel(encodeURIComponent(eventId), encodeURIComponent(jobId)),
    buildRequestInit(cred, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
      signal,
    }),
  );
  const parsed = RecapVideoJob.safeParse(body);
  if (!parsed.success) {
    throw new ApiRequestError(200, 'bad_response', '伺服器回傳的影片工作格式不正確');
  }
  return parsed.data;
}

export async function getRecapVideo(
  eventId: string,
  jobId: string,
  cred: RecapVideoCredential,
  signal?: AbortSignal,
): Promise<RecapVideoJob> {
  const { body } = await requestJson(
    API.eventRecapVideo(encodeURIComponent(eventId), encodeURIComponent(jobId)),
    buildRequestInit(cred, { method: 'GET', signal }),
  );
  const parsed = RecapVideoJob.safeParse(body);
  if (!parsed.success) {
    throw new ApiRequestError(200, 'bad_response', '伺服器回傳的影片工作格式不正確');
  }
  return parsed.data;
}

export async function fetchRecapVideoBlob(
  downloadUrl: string,
  cred: RecapVideoCredential,
  signal?: AbortSignal,
): Promise<Blob> {
  let res: Response;
  try {
    res = await fetch(downloadUrl, {
      method: 'GET',
      credentials: cred.kind === 'host' ? 'same-origin' : 'omit',
      signal,
    });
  } catch (err) {
    if (signal?.aborted) throw err;
    throw new ApiRequestError(0, 'network', '連不上伺服器，請確認網路後再試。');
  }
  if (!res.ok) {
    throw new ApiRequestError(res.status, `http_${res.status}`, '無法下載影片檔案，請稍後再試。');
  }
  return res.blob();
}
