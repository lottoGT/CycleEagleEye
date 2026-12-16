package com.cgel.karoo.core

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/** 最近一次成功取得的快照與取得時間（本機時鐘）。 */
data class FetchedSnapshot(val snapshot: RoomSnapshot, val fetchedAt: Long)

/**
 * 車友地圖用的快照輪詢（約每 5 秒，由外部的協程呼叫 [pollOnce]）。
 * 活動結束或未配對時不發請求，並清掉手上的快照：結束後不再顯示其他人的位置。
 */
class SnapshotPoller(
    private val session: RideSessionController,
    private val clock: () -> Long = System::currentTimeMillis,
) {
    private val _latest = MutableStateFlow<FetchedSnapshot?>(null)
    val latest: StateFlow<FetchedSnapshot?> = _latest.asStateFlow()

    private val _lastError = MutableStateFlow<String?>(null)
    val lastError: StateFlow<String?> = _lastError.asStateFlow()

    /** 回傳是否真的發出請求。 */
    suspend fun pollOnce(): Boolean {
        val state = session.state.value
        if (state !is SessionState.Waiting && state !is SessionState.Uploading) {
            _latest.value = null
            return false
        }
        val p = state.pairing
        val r = session.api()?.snapshot(p.eventId, p.riderToken) ?: return false
        // 請求期間可能已經結束
        if (session.state.value !is SessionState.Waiting && session.state.value !is SessionState.Uploading) {
            _latest.value = null
            return true
        }
        when (r) {
            is ApiResult.Ok -> {
                _lastError.value = null
                session.onSnapshot(r.value)
                _latest.value = if (session.isEnded) null else FetchedSnapshot(r.value, clock())
            }
            is ApiResult.HttpError -> {
                _lastError.value = r.message
                when {
                    r.code == ErrorCodes.RIDE_ENDED -> {
                        session.end(EndReason.SERVER)
                        _latest.value = null
                    }
                    r.status == 401 || r.status == 403 -> session.onAuthRejected(r.message)
                }
            }
            is ApiResult.NetworkError -> _lastError.value = r.message
        }
        return true
    }

    fun clear() {
        _latest.value = null
    }
}
