/**
 * 紀念影片工作列表與輪詢 Hook：
 * - 載入活動的影片工作列表
 * - 有 queued、waiting_map 或 rendering 工作時每 5 秒輪詢一次
 * - 分頁切換到背景時暫停，回到前景時立即更新並恢復排程
 * - 元件卸載時清除計時器與進行中的請求
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { API, type RecapVideoJob, type RecapVideoTemplate } from '@cgel/shared';
import { cancelRecapVideo, createRecapVideo, listRecapVideos, type RecapVideoCredential } from './api.js';
import {
  RECAP_VIDEO_POLL_MS,
  parseRecapVideoEnabled,
  recapVideoErrorMessage,
  shouldScheduleRecapVideoPoll,
  upsertRecapVideoJob,
} from './logic.js';

/**
 * 讀取 PublicConfig.features.recapVideo：
 * - null：尚未載入（呼叫端不應先顯示影片 UI）
 * - false：已關閉或讀取失敗
 * - true：已開啟
 */
export function useRecapVideoFlag(skip = false): boolean | null {
  const [flag, setFlag] = useState<boolean | null>(() => (skip ? false : null));

  useEffect(() => {
    if (skip) {
      setFlag(false);
      return;
    }
    setFlag(null);
    const ctrl = new AbortController();
    fetch(API.config, { signal: ctrl.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((raw) => {
        if (!ctrl.signal.aborted) setFlag(parseRecapVideoEnabled(raw));
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setFlag(false);
      });
    return () => ctrl.abort();
  }, [skip]);

  return flag;
}

export interface UseRecapVideosResult {
  jobs: RecapVideoJob[];
  loading: boolean;
  loadError: string | null;
  submittingKey: string | null;
  actionError: string | null;
  lastNotice: string | null;
  refresh: () => Promise<void>;
  generate: (riderId: string | null, template?: RecapVideoTemplate) => Promise<RecapVideoJob | null>;
  /** 取消工作（只有主辦人）；cancellingId 是正在取消的工作 id */
  cancel: (jobId: string) => Promise<void>;
  cancellingId: string | null;
  clearActionFeedback: () => void;
}

export function videoSubmittingKey(riderId: string | null, template: RecapVideoTemplate = 'map3d'): string {
  return `${template}:${riderId === null ? '__team__' : riderId}`;
}

export function useRecapVideos(
  eventId: string,
  cred: RecapVideoCredential | null,
): UseRecapVideosResult {
  const [jobs, setJobs] = useState<RecapVideoJob[]>([]);
  const [loading, setLoading] = useState(Boolean(cred));
  const [loadError, setLoadError] = useState<string | null>(null);
  const [submittingKey, setSubmittingKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [lastNotice, setLastNotice] = useState<string | null>(null);
  const [cancellingId, setCancellingId] = useState<string | null>(null);

  const aliveRef = useRef(true);
  const jobsRef = useRef(jobs);
  jobsRef.current = jobs;
  const pollAbortRef = useRef<AbortController | null>(null);

  const credKey = cred
    ? cred.kind === 'rider'
      ? `rider:${cred.riderToken}`
      : cred.kind === 'spectator'
        ? `spectator:${cred.token}`
        : 'host'
    : 'none';

  const fetchList = useCallback(
    async (silent: boolean) => {
      if (!cred) return;
      pollAbortRef.current?.abort();
      const ctrl = new AbortController();
      pollAbortRef.current = ctrl;
      if (!silent) {
        setLoading(true);
        setLoadError(null);
      }
      try {
        const list = await listRecapVideos(eventId, cred, ctrl.signal);
        if (!aliveRef.current || ctrl.signal.aborted) return;
        setJobs(list);
        setLoadError(null);
      } catch (err) {
        if (!aliveRef.current || ctrl.signal.aborted) return;
        if (!silent) {
          setLoadError(recapVideoErrorMessage(err));
        }
      } finally {
        if (aliveRef.current && !ctrl.signal.aborted && !silent) {
          setLoading(false);
        }
      }
    },
    [eventId, credKey],
  );

  useEffect(() => {
    aliveRef.current = true;
    setJobs([]);
    setLoadError(null);
    setActionError(null);
    setLastNotice(null);
    if (!cred) {
      setLoading(false);
      return () => {
        aliveRef.current = false;
      };
    }
    void fetchList(false);
    return () => {
      aliveRef.current = false;
      pollAbortRef.current?.abort();
      pollAbortRef.current = null;
    };
  }, [fetchList, credKey]);

  const shouldPoll =
    cred !== null &&
    shouldScheduleRecapVideoPoll(jobs, typeof document !== 'undefined' ? document.visibilityState : 'visible');

  useEffect(() => {
    if (!cred) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let disposed = false;

    const schedule = () => {
      clearTimeout(timer);
      if (disposed) return;
      if (!shouldScheduleRecapVideoPoll(jobsRef.current, document.visibilityState)) return;
      timer = setTimeout(async () => {
        if (disposed) return;
        if (document.visibilityState === 'visible') {
          await fetchList(true);
        }
        schedule();
      }, RECAP_VIDEO_POLL_MS);
    };

    if (shouldPoll) {
      schedule();
    }

    const onVisibilityChange = () => {
      if (disposed) return;
      clearTimeout(timer);
      if (shouldScheduleRecapVideoPoll(jobsRef.current, document.visibilityState)) {
        void fetchList(true).then(() => schedule());
      }
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      disposed = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [credKey, shouldPoll, fetchList]);

  const generate = useCallback(
    async (riderId: string | null, template: RecapVideoTemplate = 'map3d'): Promise<RecapVideoJob | null> => {
      if (!cred || cred.kind === 'spectator') return null;
      const key = videoSubmittingKey(riderId, template);
      setSubmittingKey(key);
      setActionError(null);
      setLastNotice(null);
      try {
        const res = await createRecapVideo(eventId, cred, riderId, template);
        if (!aliveRef.current) return null;
        setJobs((prev) => upsertRecapVideoJob(prev, res.job));
        if (res.reused && res.job.status === 'done') {
          if (template === 'cute' && riderId !== null && res.job.riderId === null) {
            setLastNotice('目前沒有已上傳的個人照片，已直接提供手繪版公版下載。');
          } else {
            setLastNotice('已有目前版本的影片，可直接下載。');
          }
        }
        return res.job;
      } catch (err) {
        if (!aliveRef.current) return null;
        setActionError(recapVideoErrorMessage(err));
        return null;
      } finally {
        if (aliveRef.current) setSubmittingKey(null);
      }
    },
    [eventId, credKey],
  );

  const cancel = useCallback(
    async (jobId: string): Promise<void> => {
      if (!cred || cred.kind !== 'host') return;
      setCancellingId(jobId);
      setActionError(null);
      setLastNotice(null);
      try {
        const job = await cancelRecapVideo(eventId, jobId, cred);
        if (!aliveRef.current) return;
        setJobs((prev) => upsertRecapVideoJob(prev, job));
      } catch (err) {
        if (!aliveRef.current) return;
        setActionError(recapVideoErrorMessage(err));
        void fetchList(true);
      } finally {
        if (aliveRef.current) setCancellingId(null);
      }
    },
    [eventId, credKey, fetchList],
  );

  return {
    jobs,
    loading,
    loadError,
    submittingKey,
    actionError,
    lastNotice,
    refresh: () => fetchList(false),
    generate,
    cancel,
    cancellingId,
    clearActionFeedback: () => {
      setActionError(null);
      setLastNotice(null);
    },
  };
}
