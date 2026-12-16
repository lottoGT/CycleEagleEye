/**
 * 活動回顧照片 REST API 封裝（車手頁與主辦人頁共用）。
 * 憑證依身分分別以 Authorization: Bearer（車手）或 same-origin cookie（主辦人）傳遞。
 */
import {
  API,
  RecapPhoto,
  RecapPhotosResponse,
  type PatchRecapPhotoRequest,
  type UploadRecapPhotoMeta,
} from '@cgel/shared';
import { ApiRequestError } from '../../route-planner/api.js';

export type RecapPhotoCredential = { kind: 'rider'; token: string } | { kind: 'host' };

function buildRequestInit(cred: RecapPhotoCredential, init: RequestInit): RequestInit {
  const headers = new Headers(init.headers);
  if (cred.kind === 'rider') {
    headers.set('authorization', `Bearer ${cred.token}`);
  }
  return {
    ...init,
    headers,
    credentials: cred.kind === 'host' ? 'same-origin' : 'omit',
  };
}

async function requestJson(path: string, init: RequestInit): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(path, init);
  } catch (err) {
    if (init.signal?.aborted) throw err;
    throw new ApiRequestError(0, 'network', '連不上伺服器，請確認網路後再試。');
  }
  if (res.status === 204) return undefined;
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
  return body;
}

export async function listRecapPhotos(
  eventId: string,
  cred: RecapPhotoCredential,
  signal?: AbortSignal,
): Promise<RecapPhoto[]> {
  const body = await requestJson(
    API.eventRecapPhotos(encodeURIComponent(eventId)),
    buildRequestInit(cred, { method: 'GET', signal }),
  );
  const parsed = RecapPhotosResponse.safeParse(body);
  if (!parsed.success) {
    throw new ApiRequestError(200, 'bad_response', '伺服器回傳的照片清單格式不正確');
  }
  return parsed.data.photos;
}

export async function uploadRecapPhoto(
  eventId: string,
  cred: RecapPhotoCredential,
  imageBlob: Blob,
  meta: UploadRecapPhotoMeta,
  signal?: AbortSignal,
): Promise<RecapPhoto> {
  const form = new FormData();
  form.set('image', imageBlob, 'photo.jpg');
  form.set('meta', JSON.stringify(meta));
  const body = await requestJson(
    API.eventRecapPhotos(encodeURIComponent(eventId)),
    buildRequestInit(cred, { method: 'POST', body: form, signal }),
  );
  const parsed = RecapPhoto.safeParse(body);
  if (!parsed.success) {
    throw new ApiRequestError(200, 'bad_response', '伺服器回傳的照片資料格式不正確');
  }
  return parsed.data;
}

export async function patchRecapPhoto(
  eventId: string,
  photoId: string,
  cred: RecapPhotoCredential,
  patch: PatchRecapPhotoRequest,
): Promise<RecapPhoto> {
  const body = await requestJson(
    API.eventRecapPhoto(encodeURIComponent(eventId), encodeURIComponent(photoId)),
    buildRequestInit(cred, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(patch),
    }),
  );
  const parsed = RecapPhoto.safeParse(body);
  if (!parsed.success) {
    throw new ApiRequestError(200, 'bad_response', '伺服器回傳的照片資料格式不正確');
  }
  return parsed.data;
}

export async function deleteRecapPhoto(
  eventId: string,
  photoId: string,
  cred: RecapPhotoCredential,
): Promise<void> {
  await requestJson(
    API.eventRecapPhoto(encodeURIComponent(eventId), encodeURIComponent(photoId)),
    buildRequestInit(cred, { method: 'DELETE' }),
  );
}
