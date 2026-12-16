/**
 * 活動照片上傳與管理區塊（車手頁與主辦人頁共用）：
 * - 多張選取、讀 EXIF（GPS／拍攝時間／Orientation）、canvas 縮圖去 EXIF 後逐張上傳
 * - 422 photo_needs_location 時自動跳出 Leaflet 地圖讓使用者點位置（有路線會吸附最近點）
 * - 顯示定位方式（照片座標／依拍攝時間／手動），支援改位置（PATCH）、改說明、刪除
 * - 主辦人模式額外提供「代傳對齊車手軌跡」選單，並可刪除任何一張照片
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  RECAP_CAPTION_MAX_CHARS,
  RECAP_PHOTOS_PER_RIDER_MAX,
  type LatLng,
  type RecapPhoto,
  type RecapPhotoPlacement,
  type RideEvent,
  type Route,
} from '@cgel/shared';
import { Button, Notice, Panel, Select, Spinner, TextInput, confirmDialog, toast } from '../../../ui/index.js';
import { isRecapVideoVisible, useRecapVideoFlag } from '../video/index.js';
import { deleteRecapPhoto, listRecapPhotos, patchRecapPhoto, uploadRecapPhoto, type RecapPhotoCredential } from './api.js';
import { preparePhotoForUpload, type PreparedPhoto } from './image.js';
import { LocationPickerModal } from './LocationPickerModal.js';
import {
  canManageRecapPhoto,
  formatPhotoTime,
  isPhotoNeedsLocationError,
  placementLabel,
  recapPhotoErrorMessage,
  sortRecapPhotos,
  upsertRecapPhoto,
  type PhotoViewer,
} from './logic.js';
import './photos.css';

export interface RecapPhotosSectionProps {
  eventId: string;
  cred: RecapPhotoCredential;
  viewer: PhotoViewer;
  event: Pick<RideEvent, 'startsAt' | 'endsAt' | 'region' | 'recapPhotosPerRider'>;
  route: Route | null;
  /** 主辦人代傳時選擇要對哪位車手的軌跡（matchRiderId） */
  riders?: readonly { id: string; name: string }[];
  /** 地圖選點的預設中心（例如車手目前座標） */
  fallbackCenter?: LatLng | null;
  /** 'rider' 用車手頁 .rd-section；'host' 用後台 Panel */
  variant: 'rider' | 'host';
}

type UploadTaskStatus = 'preparing' | 'uploading' | 'needs_location' | 'done' | 'error';

interface UploadTask {
  id: string;
  fileName: string;
  status: UploadTaskStatus;
  message: string;
  caption: string | null;
  matchRiderId: string | null;
  prepared: PreparedPhoto | null;
  placement?: RecapPhotoPlacement;
}

type PickerTarget =
  | { kind: 'upload'; taskId: string }
  | { kind: 'patch'; photo: RecapPhoto };

let taskSeq = 0;

export function RecapPhotosSection({
  eventId,
  cred,
  viewer,
  event,
  route,
  riders = [],
  fallbackCenter = null,
  variant,
}: RecapPhotosSectionProps) {
  const [photos, setPhotos] = useState<RecapPhoto[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const recapVideoVisible = isRecapVideoVisible(useRecapVideoFlag());

  const [captionDraft, setCaptionDraft] = useState('');
  const [matchRiderId, setMatchRiderId] = useState('');
  const [tasks, setTasks] = useState<UploadTask[]>([]);
  const [busyBatch, setBusyBatch] = useState(false);

  const [pickerTarget, setPickerTarget] = useState<PickerTarget | null>(null);
  const [pickerQueue, setPickerQueue] = useState<string[]>([]);
  const [pickerBusy, setPickerBusy] = useState(false);

  const [editingCaptionId, setEditingCaptionId] = useState<string | null>(null);
  const [editingCaptionText, setEditingCaptionText] = useState('');
  const [busyPhotoId, setBusyPhotoId] = useState<string | null>(null);
  const [previewPhoto, setPreviewPhoto] = useState<RecapPhoto | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const tasksRef = useRef<UploadTask[]>(tasks);
  tasksRef.current = tasks;
  const captionInputId = useId();
  const matchSelectId = useId();
  const fileInputId = useId();

  // 卸載時釋放尚未回收的預覽 ObjectURL
  useEffect(() => {
    return () => {
      for (const t of tasksRef.current) {
        if (t.prepared) URL.revokeObjectURL(t.prepared.previewUrl);
      }
    };
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const list = await listRecapPhotos(eventId, cred);
      setPhotos(sortRecapPhotos(list));
    } catch (err) {
      setLoadError(recapPhotoErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [eventId, cred]);

  useEffect(() => {
    void load();
  }, [load]);

  const updateTask = useCallback((id: string, patch: Partial<UploadTask>) => {
    setTasks((prev) => prev.map((t) => (t.id === id ? { ...t, ...patch } : t)));
  }, []);

  const openNextQueuedPicker = useCallback((remainingIds: string[]) => {
    const [nextId, ...rest] = remainingIds;
    setPickerQueue(rest);
    if (nextId) setPickerTarget({ kind: 'upload', taskId: nextId });
    else setPickerTarget(null);
  }, []);

  const submitPreparedTask = useCallback(
    async (task: UploadTask, manual: LatLng | null, showOkToast = true) => {
      const prepared = task.prepared;
      if (!prepared) return;
      updateTask(task.id, { status: 'uploading', message: '上傳中…' });
      try {
        const uploaded = await uploadRecapPhoto(eventId, cred, prepared.blob, {
          takenAt: prepared.exif.takenAt,
          gps: prepared.exif.gps,
          manual,
          caption: task.caption,
          matchRiderId: viewer.kind === 'host' ? task.matchRiderId : null,
        });
        URL.revokeObjectURL(prepared.previewUrl);
        updateTask(task.id, {
          status: 'done',
          prepared: null,
          placement: uploaded.placement,
          message: `已上傳（${placementLabel(uploaded.placement)}）`,
        });
        setPhotos((prev) => upsertRecapPhoto(prev, uploaded));
        if (showOkToast) toast(`照片已上傳（${placementLabel(uploaded.placement)}）`, 'ok');
        return { outcome: 'done' as const };
      } catch (err) {
        if (isPhotoNeedsLocationError(err)) {
          updateTask(task.id, {
            status: 'needs_location',
            message: '沒有座標或符合的軌跡，請在地圖上點選位置',
          });
          return { outcome: 'needs_location' as const };
        }
        const msg = recapPhotoErrorMessage(err);
        updateTask(task.id, { status: 'error', message: msg });
        toast(msg, 'error');
        return { outcome: 'error' as const };
      }
    },
    [eventId, cred, viewer.kind, updateTask],
  );

  const handleFilesSelected = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const selected = Array.from(files);
    if (fileInputRef.current) fileInputRef.current.value = '';

    const batchCaption = captionDraft.trim() ? captionDraft.trim().slice(0, RECAP_CAPTION_MAX_CHARS) : null;
    const batchMatchRider = viewer.kind === 'host' && matchRiderId ? matchRiderId : null;

    const newTasks: UploadTask[] = selected.map((file) => ({
      id: `photo-task-${++taskSeq}`,
      fileName: file.name || '照片.jpg',
      status: 'preparing',
      message: '讀取 EXIF 與縮圖中…',
      caption: batchCaption,
      matchRiderId: batchMatchRider,
      prepared: null,
    }));

    setTasks((prev) => [...newTasks, ...prev].slice(0, 20));
    setBusyBatch(true);

    const needsLocationIds: string[] = [];
    let okCount = 0;

    for (let i = 0; i < selected.length; i++) {
      const file = selected[i]!;
      const task = newTasks[i]!;
      try {
        const prepared = await preparePhotoForUpload(file);
        const readyTask: UploadTask = { ...task, prepared };
        updateTask(task.id, { prepared });
        const res = await submitPreparedTask(readyTask, null, false);
        if (res?.outcome === 'done') okCount++;
        else if (res?.outcome === 'needs_location') needsLocationIds.push(task.id);
      } catch (err) {
        const msg = recapPhotoErrorMessage(err);
        updateTask(task.id, { status: 'error', message: msg });
        toast(msg, 'error');
      }
    }

    setBusyBatch(false);
    if (batchCaption) setCaptionDraft('');
    if (okCount > 0) toast(`已上傳 ${okCount} 張照片`, 'ok');

    if (needsLocationIds.length > 0) {
      setPickerTarget((current) => {
        if (current) {
          setPickerQueue((q) => [...q, ...needsLocationIds]);
          return current;
        }
        const [first, ...rest] = needsLocationIds;
        setPickerQueue(rest);
        return first ? { kind: 'upload', taskId: first } : null;
      });
    }
  };

  const handlePickerConfirm = async (loc: LatLng) => {
    if (!pickerTarget) return;
    setPickerBusy(true);
    try {
      if (pickerTarget.kind === 'upload') {
        const task = tasksRef.current.find((t) => t.id === pickerTarget.taskId);
        if (task?.prepared) {
          await submitPreparedTask(task, loc);
        }
        openNextQueuedPicker(pickerQueue);
      } else {
        const updated = await patchRecapPhoto(eventId, pickerTarget.photo.id, cred, { manual: loc });
        setPhotos((prev) => upsertRecapPhoto(prev, updated));
        toast('已更新照片位置', 'ok');
        setPickerTarget(null);
      }
    } catch (err) {
      toast(recapPhotoErrorMessage(err), 'error');
    } finally {
      setPickerBusy(false);
    }
  };

  const handlePickerCancel = () => {
    if (pickerBusy) return;
    if (pickerTarget?.kind === 'upload') {
      openNextQueuedPicker(pickerQueue);
    } else {
      setPickerTarget(null);
    }
  };

  const handleSaveCaption = async (photo: RecapPhoto) => {
    setBusyPhotoId(photo.id);
    try {
      const nextCaption = editingCaptionText.trim() ? editingCaptionText.trim() : null;
      const updated = await patchRecapPhoto(eventId, photo.id, cred, { caption: nextCaption });
      setPhotos((prev) => upsertRecapPhoto(prev, updated));
      setEditingCaptionId(null);
      toast('已更新說明', 'ok');
    } catch (err) {
      toast(recapPhotoErrorMessage(err), 'error');
    } finally {
      setBusyPhotoId(null);
    }
  };

  const handleDelete = async (photo: RecapPhoto) => {
    const ok = await confirmDialog({
      title: '刪除照片？',
      message: '刪除後這張照片不會出現在回顧動畫與照片牆，這個動作無法復原。',
      confirmLabel: '刪除',
      danger: true,
    });
    if (!ok) return;
    setBusyPhotoId(photo.id);
    try {
      await deleteRecapPhoto(eventId, photo.id, cred);
      setPhotos((prev) => prev.filter((p) => p.id !== photo.id));
      if (previewPhoto?.id === photo.id) setPreviewPhoto(null);
      toast('已刪除照片', 'ok');
    } catch (err) {
      toast(recapPhotoErrorMessage(err), 'error');
    } finally {
      setBusyPhotoId(null);
    }
  };

  const activeUploadTask = useMemo(() => {
    if (pickerTarget?.kind !== 'upload') return null;
    return tasks.find((t) => t.id === pickerTarget.taskId) ?? null;
  }, [pickerTarget, tasks]);

  const pickerModalProps = useMemo(() => {
    if (!pickerTarget) return null;
    if (pickerTarget.kind === 'upload') {
      if (!activeUploadTask?.prepared) return null;
      return {
        title: '點選拍攝地點',
        previewUrl: activeUploadTask.prepared.previewUrl,
        fileName: activeUploadTask.fileName,
        initialLocation: null,
      };
    }
    return {
      title: '修改拍攝地點',
      previewUrl: pickerTarget.photo.imageUrl,
      fileName: pickerTarget.photo.caption ?? `${pickerTarget.photo.uploader.name} 的照片`,
      initialLocation: { lat: pickerTarget.photo.lat, lng: pickerTarget.photo.lng },
    };
  }, [pickerTarget, activeUploadTask]);

  const content = (
    <div className="rp-photos-wrap">
      <div className="rp-photos-upload">
        <div className="rp-photos-controls">
          <div className="rp-photos-field">
            <label htmlFor={captionInputId} className="rp-photos-label">
              照片說明（選填）
            </label>
            <TextInput
              id={captionInputId}
              value={captionDraft}
              maxLength={RECAP_CAPTION_MAX_CHARS}
              placeholder={`例如：大坪頂休息站（最多 ${RECAP_CAPTION_MAX_CHARS} 字）`}
              disabled={busyBatch}
              onChange={(e) => setCaptionDraft(e.target.value)}
            />
          </div>

          {viewer.kind === 'host' ? (
            <div className="rp-photos-field">
              <label htmlFor={matchSelectId} className="rp-photos-label">
                代傳時對齊車手軌跡（無 GPS 時使用）
              </label>
              <Select
                id={matchSelectId}
                value={matchRiderId}
                disabled={busyBatch}
                onChange={(e) => setMatchRiderId(e.target.value)}
              >
                <option value="">不對齊軌跡（無 GPS 時手動點地圖）</option>
                {riders.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </Select>
            </div>
          ) : null}
        </div>

        <div className="rp-photos-pick-row">
          <input
            ref={fileInputRef}
            id={fileInputId}
            type="file"
            accept="image/*"
            multiple
            className="rp-photos-file-input"
            disabled={busyBatch}
            onChange={(e) => void handleFilesSelected(e.target.files)}
          />
          <Button
            variant="primary"
            size="sm"
            busy={busyBatch}
            disabled={busyBatch}
            onClick={() => fileInputRef.current?.click()}
          >
            {busyBatch ? '上傳中…' : '選擇照片上傳'}
          </Button>
          <span className="rp-photos-hint">
            {viewer.kind === 'rider'
              ? (event.recapPhotosPerRider ?? RECAP_PHOTOS_PER_RIDER_MAX) === 0
                ? '這場活動不開放車友上傳照片。'
                : `每人最多 ${event.recapPhotosPerRider ?? RECAP_PHOTOS_PER_RIDER_MAX} 張，會自動縮圖並依 GPS 或拍攝時間定位。`
              : '可一次選多張，會自動縮圖並依 GPS 或拍攝時間定位。'}
          </span>
        </div>

        {tasks.length > 0 ? (
          <ul className="rp-photos-tasks" aria-label="上傳進度">
            {tasks.map((task) => (
              <li key={task.id} className="rp-photos-task" data-status={task.status}>
                {task.prepared ? <img src={task.prepared.previewUrl} alt="" className="rp-photos-task-thumb" /> : null}
                <div className="rp-photos-task-body">
                  <div className="rp-photos-task-name">{task.fileName}</div>
                  <div className="rp-photos-task-msg" role={task.status === 'error' ? 'alert' : undefined}>
                    {task.message}
                  </div>
                </div>
                {task.status === 'needs_location' && task.prepared ? (
                  <Button
                    size="sm"
                    variant="primary"
                    onClick={() => setPickerTarget({ kind: 'upload', taskId: task.id })}
                  >
                    點地圖補位置
                  </Button>
                ) : null}
                {task.status === 'done' || task.status === 'error' ? (
                  <button
                    type="button"
                    className="rp-photos-dismiss"
                    aria-label={`清除 ${task.fileName}`}
                    onClick={() => {
                      if (task.prepared) URL.revokeObjectURL(task.prepared.previewUrl);
                      setTasks((prev) => prev.filter((t) => t.id !== task.id));
                    }}
                  >
                    ✕
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
      </div>

      {loading ? (
        <div className="rp-photos-loading">
          <Spinner label="載入照片中" />
        </div>
      ) : loadError ? (
        <Notice tone="error" title="無法載入活動照片">
          <p>{loadError}</p>
          <div className="rp-photos-retry">
            <Button size="sm" onClick={() => void load()}>
              重試
            </Button>
          </div>
        </Notice>
      ) : photos.length === 0 ? (
        <p className="rp-photos-empty">
          還沒有活動照片。騎完或休息時可以拍幾張，{recapVideoVisible ? '之後會出現在回顧影片裡。' : '之後會出現在活動回顧裡。'}
        </p>
      ) : (
        <ul className="rp-photos-grid" aria-label="活動照片列表">
          {photos.map((photo) => {
            const canManage = canManageRecapPhoto(photo, viewer);
            const isBusy = busyPhotoId === photo.id;
            const isEditingCaption = editingCaptionId === photo.id;
            return (
              <li key={photo.id} className="rp-photo-card">
                <button
                  type="button"
                  className="rp-photo-thumb-btn"
                  aria-label={`檢視 ${photo.uploader.name} 上傳的照片`}
                  onClick={() => setPreviewPhoto(photo)}
                >
                  <img
                    src={photo.imageUrl}
                    alt={photo.caption ?? `${photo.uploader.name} 上傳的活動照片`}
                    loading="lazy"
                    className="rp-photo-thumb"
                  />
                  <span className="rp-photo-badge" data-placement={photo.placement}>
                    {placementLabel(photo.placement)}
                  </span>
                </button>

                <div className="rp-photo-card-body">
                  <div className="rp-photo-meta">
                    <strong className="rp-photo-uploader">{photo.uploader.name}</strong>
                    {photo.routeDistM !== null ? (
                      <span>{(photo.routeDistM / 1000).toFixed(1)} km</span>
                    ) : (
                      <span>路線外</span>
                    )}
                    {photo.takenAt !== null ? <span>{formatPhotoTime(photo.takenAt)}</span> : null}
                  </div>

                  {isEditingCaption ? (
                    <form
                      className="rp-photo-caption-form"
                      onSubmit={(e) => {
                        e.preventDefault();
                        void handleSaveCaption(photo);
                      }}
                    >
                      <TextInput
                        value={editingCaptionText}
                        maxLength={RECAP_CAPTION_MAX_CHARS}
                        placeholder="留空可清除說明"
                        disabled={isBusy}
                        onChange={(e) => setEditingCaptionText(e.target.value)}
                      />
                      <div className="rp-photo-caption-actions">
                        <Button type="submit" size="sm" variant="primary" busy={isBusy} disabled={isBusy}>
                          儲存
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={isBusy}
                          onClick={() => setEditingCaptionId(null)}
                        >
                          取消
                        </Button>
                      </div>
                    </form>
                  ) : photo.caption ? (
                    <p className="rp-photo-caption">{photo.caption}</p>
                  ) : null}

                  {canManage && !isEditingCaption ? (
                    <div className="rp-photo-actions">
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={isBusy}
                        onClick={() => setPickerTarget({ kind: 'patch', photo })}
                      >
                        改位置
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={isBusy}
                        onClick={() => {
                          setEditingCaptionId(photo.id);
                          setEditingCaptionText(photo.caption ?? '');
                        }}
                      >
                        {photo.caption ? '改說明' : '加說明'}
                      </Button>
                      <Button
                        size="sm"
                        variant="danger"
                        busy={isBusy}
                        disabled={isBusy}
                        onClick={() => void handleDelete(photo)}
                      >
                        刪除
                      </Button>
                    </div>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {pickerModalProps ? (
        <LocationPickerModal
          title={pickerModalProps.title}
          previewUrl={pickerModalProps.previewUrl}
          fileName={pickerModalProps.fileName}
          route={route}
          region={event.region}
          initialLocation={pickerModalProps.initialLocation}
          fallbackCenter={fallbackCenter}
          busy={pickerBusy}
          onConfirm={(loc) => void handlePickerConfirm(loc)}
          onCancel={handlePickerCancel}
        />
      ) : null}

      {previewPhoto ? (
        <div
          className="rp-photo-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="照片大圖"
          onClick={(e) => {
            if (e.target === e.currentTarget) setPreviewPhoto(null);
          }}
        >
          <div className="rp-photo-lightbox">
            <button
              type="button"
              className="rp-photo-close-btn rp-photo-lightbox-close"
              aria-label="關閉大圖"
              onClick={() => setPreviewPhoto(null)}
            >
              ✕
            </button>
            <img
              src={previewPhoto.imageUrl}
              alt={previewPhoto.caption ?? `${previewPhoto.uploader.name} 上傳的照片`}
              className="rp-photo-lightbox-img"
            />
            <div className="rp-photo-lightbox-info">
              <div className="rp-photo-meta">
                <strong>{previewPhoto.uploader.name}</strong>
                <span>{placementLabel(previewPhoto.placement)}</span>
                {previewPhoto.routeDistM !== null ? (
                  <span>{(previewPhoto.routeDistM / 1000).toFixed(1)} km</span>
                ) : null}
                {previewPhoto.takenAt !== null ? <span>{formatPhotoTime(previewPhoto.takenAt)}</span> : null}
              </div>
              {previewPhoto.caption ? <p className="rp-photo-caption">{previewPhoto.caption}</p> : null}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );

  if (variant === 'host') {
    return (
      <Panel
        title={
          <>
            活動照片
            <span className="host-muted host-title-extra">・{photos.length} 張</span>
          </>
        }
      >
        {content}
      </Panel>
    );
  }

  return (
    <section className="rd-section rp-photos-rider-section" aria-label="活動照片">
      <h2 className="rp-photos-rider-title">
        <span>活動照片</span>
        <span className="rd-muted rd-normal">{photos.length} 張</span>
      </h2>
      {content}
    </section>
  );
}
