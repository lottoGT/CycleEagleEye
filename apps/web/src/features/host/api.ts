import {
  API,
  type ChatMuteRequest,
  type CreateEventRequest,
  type EventLinks,
  type SupportInvite,
  type SupportNameRequest,
  type HostRider,
  type HostSettingsResponse,
  type MeResponse,
  type ReopenLinksResponse,
  type RideEvent,
  type RideLogResponse,
  type RideLogTrashResponse,
  type RoomSnapshot,
  type HostEventSummary,
  type SimulatorStartRequest,
  type SimulatorStatus,
  type UpdateEventRequest,
  type UpdateHostSettingsRequest,
  type OsmPackStatusResponse,
  type UpdateStatusResponse,
  type VideoPackStatusResponse,
  type VideoToolsStatusResponse,
} from '@cgel/shared';
import { ApiRequestError } from '../route-planner/api.js';

export { ApiRequestError };

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, { credentials: 'same-origin', ...init });
  } catch {
    throw new ApiRequestError(0, 'network', '連不上伺服器，請確認伺服器有在執行。');
  }
  if (res.status === 204) return undefined as T;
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
      err?.message ?? (res.status === 401 ? '需要主辦人登入' : `伺服器錯誤（${res.status}）`),
      err?.details,
    );
  }
  return body as T;
}

const jsonInit = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

export type HostEventLinks = EventLinks & { externalLinksExpireAt?: number };

export const hostApi = {
  me: () => request<MeResponse>(API.me),
  login: (passcode: string) => request<MeResponse>(API.login, jsonInit('POST', { passcode })),
  logout: () => request<MeResponse>(API.logout, { method: 'POST' }),

  events: () => request<HostEventSummary[]>(API.events),
  rideLog: () => request<RideLogResponse>(API.hostRideLog),
  rideLogTrash: () => request<RideLogTrashResponse>(`${API.hostRideLog}?trash=1`),
  settings: () => request<HostSettingsResponse>(API.hostSettings),
  updateSettings: (body: UpdateHostSettingsRequest) =>
    request<HostSettingsResponse>(API.hostSettings, jsonInit('PATCH', body)),
  update: () => request<UpdateStatusResponse>(API.update),
  checkUpdate: () => request<{ ok: true }>(API.updateCheck, jsonInit('POST', {})),
  installUpdate: (version: string) => request<{ ok: true }>(API.updateInstall, jsonInit('POST', { version })),
  cancelUpdate: () => request<{ ok: true }>(API.updateCancel, jsonInit('POST', {})),
  updateUpdateSettings: (autoCheck: boolean) => request<{ ok: true }>(API.updateSettings, jsonInit('PUT', { autoCheck })),
  videoTools: () => request<VideoToolsStatusResponse>(API.videoTools),
  retryVideoTools: () => request<VideoToolsStatusResponse>(API.videoToolsRetry, { method: 'POST' }),
  videoPack: () => request<VideoPackStatusResponse>(API.videoPack),
  startVideoPack: () => request<VideoPackStatusResponse>(API.videoPack, jsonInit('POST', { acceptLicense: true })),
  cancelVideoPack: () => request<VideoPackStatusResponse>(API.videoPackCancel, { method: 'POST' }),
  removeVideoPack: () => request<VideoPackStatusResponse>(API.videoPack, { method: 'DELETE' }),
  osmPack: () => request<OsmPackStatusResponse>(API.osmPack),
  startOsmPack: () => request<OsmPackStatusResponse>(API.osmPack, jsonInit('POST', { acceptLicense: true })),
  cancelOsmPack: () => request<OsmPackStatusResponse>(API.osmPackCancel, { method: 'POST' }),
  removeOsmPack: () => request<OsmPackStatusResponse>(API.osmPack, { method: 'DELETE' }),
  event: (id: string) => request<RideEvent>(API.event(id)),
  createEvent: (body: CreateEventRequest) => request<RideEvent>(API.events, jsonInit('POST', body)),
  updateEvent: (id: string, body: UpdateEventRequest) => request<RideEvent>(API.event(id), jsonInit('PATCH', body)),
  deleteEvent: (id: string) => request<void>(API.event(id), { method: 'DELETE' }),
  finishEvent: (id: string) => request<RideEvent>(API.eventFinish(id), { method: 'POST' }),
  trashEvent: (id: string) => request<RideEvent>(API.eventTrash(id), { method: 'POST' }),
  restoreEvent: (id: string) => request<RideEvent>(API.eventTrash(id), { method: 'DELETE' }),

  links: (id: string) => request<HostEventLinks>(API.eventLinks(id)),
  regenerateLinks: (id: string) => request<HostEventLinks>(API.eventLinks(id), { method: 'POST' }),
  reopenLinks: (id: string) => request<ReopenLinksResponse>(API.eventReopenLinks(id), { method: 'POST' }),

  supportLinks: (id: string) => request<SupportInvite[]>(API.supportVehicles(id)),
  addSupport: (id: string, body: SupportNameRequest) =>
    request<SupportInvite>(API.supportVehicles(id), jsonInit('POST', body)),
  renameSupport: (id: string, vehicleId: string, body: SupportNameRequest) =>
    request<void>(API.supportVehicle(id, vehicleId), jsonInit('PATCH', body)),
  deleteSupport: (id: string, vehicleId: string) =>
    request<void>(API.supportVehicle(id, vehicleId), { method: 'DELETE' }),

  riders: (id: string) => request<HostRider[]>(API.joinEvent(id)),
  removeRider: (eventId: string, riderId: string) =>
    request<void>(API.eventRider(eventId, encodeURIComponent(riderId)), { method: 'DELETE' }),
  snapshot: (id: string) => request<RoomSnapshot>(API.snapshot(id)),

  simulator: (id: string) => request<SimulatorStatus>(API.simulator(id)),
  startSimulator: (id: string, body: SimulatorStartRequest) =>
    request<SimulatorStatus>(API.simulator(id), jsonInit('POST', body)),
  stopSimulator: (id: string, purge = false) =>
    request<SimulatorStatus>(`${API.simulator(id)}${purge ? '?purge=1' : ''}`, { method: 'DELETE' }),

  deleteChatMessage: (eventId: string, messageId: string) =>
    request<void>(API.eventChatMessage(encodeURIComponent(eventId), encodeURIComponent(messageId)), {
      method: 'DELETE',
    }),
  muteChatClient: (eventId: string, body: ChatMuteRequest) =>
    request<void>(API.eventChatMute(encodeURIComponent(eventId)), jsonInit('POST', body)),
  unmuteChatClient: (eventId: string, body: ChatMuteRequest) =>
    request<void>(API.eventChatMute(encodeURIComponent(eventId)), jsonInit('DELETE', body)),
};

export const isUnauthorized = (err: unknown) => err instanceof ApiRequestError && err.unauthorized;
export const errorMessage = (err: unknown) => (err instanceof Error ? err.message : String(err));

