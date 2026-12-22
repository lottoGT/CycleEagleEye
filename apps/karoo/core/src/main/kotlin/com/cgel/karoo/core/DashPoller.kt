package com.cgel.karoo.core

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/** 最近一次成功取得的儀表板狀態與取得時間（本機時鐘）。 */
data class FetchedDash(val dash: RiderDashResponse, val fetchedAt: Long)

/** 儀表板保留的一則聊天訊息；[highlightUntil] 大於目前本機時間時在欄位上顯示黃底。 */
data class DashChatItem(
    val message: DashChatMessage,
    val receivedAt: Long,
    val highlightUntil: Long,
) {
    fun isHighlighted(nowMs: Long): Boolean = nowMs < highlightUntil
}

/**
 * 車錶儀表板輪詢（約每 15 秒一次，由外部協程呼叫 [pollOnce]）。
 * - 只在上傳中（[SessionState.Uploading]）發送請求，帶 `afterChatId`；
 * - 保留最近 [ContractConstants.DASH_CHAT_LIMIT]（5）則聊天，新訊息在欄位上標黃底 30 秒（不彈窗）；
 * - 回應的 `startsAt`／`endsAt`、活動結束或完騎狀態交由 [RideSessionController.onDash] 同步；
 * - 401／403／404 交由 [RideSessionController.onAuthRejected]。
 */
class DashPoller(
    private val session: RideSessionController,
    private val clock: () -> Long = System::currentTimeMillis,
) {
    private val mutex = Mutex()

    private val _latest = MutableStateFlow<FetchedDash?>(null)
    val latest: StateFlow<FetchedDash?> = _latest.asStateFlow()

    private val _chatHistory = MutableStateFlow<List<DashChatItem>>(emptyList())
    val chatHistory: StateFlow<List<DashChatItem>> = _chatHistory.asStateFlow()

    private val _lastError = MutableStateFlow<String?>(null)
    val lastError: StateFlow<String?> = _lastError.asStateFlow()

    private val _consecutiveFailures = MutableStateFlow(0)
    val consecutiveFailures: StateFlow<Int> = _consecutiveFailures.asStateFlow()

    private val _hasSyncedOnce = MutableStateFlow(false)
    val hasSyncedOnce: StateFlow<Boolean> = _hasSyncedOnce.asStateFlow()

    private var trackedEventId: String? = null
    private var afterChatId: String? = null
    private var hasPolledInitial: Boolean = false
    private val seenChatIds = LinkedHashSet<String>()

    /** 回傳是否真的發出請求。 */
    suspend fun pollOnce(): Boolean {
        val state = session.state.value
        if (state !is SessionState.Uploading) {
            if (state !is SessionState.Waiting) {
                clear()
            } else if (trackedEventId != null && trackedEventId != state.pairing.eventId) {
                clear()
            }
            return false
        }

        val p = state.pairing
        val queryAfter = mutex.withLock {
            ensureEventLocked(p.eventId)
            afterChatId
        }
        val r = session.api()?.dash(p.eventId, p.riderToken, queryAfter) ?: return false

        // 請求期間狀態或活動可能已經改變
        val afterState = session.state.value
        if (afterState !is SessionState.Uploading || afterState.pairing.eventId != p.eventId) {
            if (afterState !is SessionState.Waiting) clear()
            return true
        }

        when (r) {
            is ApiResult.Ok -> {
                val dash = r.value
                _lastError.value = null
                _consecutiveFailures.value = 0
                _hasSyncedOnce.value = true
                session.onDash(dash)
                if (session.isEnded || session.state.value is SessionState.Finished) {
                    clear()
                    return true
                }
                val now = clock()
                _latest.value = FetchedDash(dash, now)
                mutex.withLock {
                    if (trackedEventId == p.eventId) {
                        handleIncomingChatLocked(dash, now)
                    }
                }
            }
            is ApiResult.HttpError -> {
                _lastError.value = r.message
                when {
                    r.code == ErrorCodes.RIDE_ENDED -> {
                        session.end(EndReason.SERVER)
                        clear()
                    }
                    r.status == 401 || r.status == 403 || r.status == 404 -> {
                        session.onAuthRejected(r.message)
                        clear()
                    }
                    else -> _consecutiveFailures.value += 1
                }
            }
            is ApiResult.NetworkError -> {
                _lastError.value = r.message
                _consecutiveFailures.value += 1
            }
        }
        return true
    }

    suspend fun clear() = mutex.withLock {
        clearLocked()
    }

    /** 非 suspend 清除（供無需等待的清理流程呼叫，會在狀態重設時使用）。 */
    fun clearBlocking() {
        _latest.value = null
        _chatHistory.value = emptyList()
        _lastError.value = null
        _consecutiveFailures.value = 0
        _hasSyncedOnce.value = false
        trackedEventId = null
        afterChatId = null
        hasPolledInitial = false
        seenChatIds.clear()
    }

    private fun clearLocked() {
        _latest.value = null
        _chatHistory.value = emptyList()
        _lastError.value = null
        _consecutiveFailures.value = 0
        _hasSyncedOnce.value = false
        trackedEventId = null
        afterChatId = null
        hasPolledInitial = false
        seenChatIds.clear()
    }

    private fun ensureEventLocked(eventId: String) {
        if (trackedEventId != eventId) {
            clearLocked()
            trackedEventId = eventId
        }
    }

    private fun handleIncomingChatLocked(
        dash: RiderDashResponse,
        now: Long,
    ) {
        val incoming = dash.chat
        if (incoming.isNotEmpty()) {
            afterChatId = incoming.last().id
        }

        if (!hasPolledInitial) {
            hasPolledInitial = true
            for (m in incoming) seenChatIds.add(m.id)
            trimIdSet(seenChatIds)
            val items = incoming.map { m ->
                val age = dash.serverTime - m.sentAt
                val highlightUntil = if (age in 0L until CHAT_HIGHLIGHT_MS) {
                    now + (CHAT_HIGHLIGHT_MS - age)
                } else {
                    0L
                }
                DashChatItem(m, receivedAt = now, highlightUntil = highlightUntil)
            }
            mergeChatItemsLocked(items)
            return
        }

        if (incoming.isEmpty()) return

        val newItems = mutableListOf<DashChatItem>()
        for (m in incoming) {
            if (seenChatIds.add(m.id)) {
                newItems += DashChatItem(m, receivedAt = now, highlightUntil = now + CHAT_HIGHLIGHT_MS)
            }
        }
        trimIdSet(seenChatIds)
        mergeChatItemsLocked(newItems)
    }

    private fun mergeChatItemsLocked(incoming: List<DashChatItem>) {
        if (incoming.isEmpty()) return
        val byId = LinkedHashMap<String, DashChatItem>()
        for (existing in _chatHistory.value) {
            byId[existing.message.id] = existing
        }
        for (item in incoming) {
            byId.putIfAbsent(item.message.id, item)
        }
        val merged = byId.values.toList()
        _chatHistory.value = if (merged.size > ContractConstants.DASH_CHAT_LIMIT) {
            merged.takeLast(ContractConstants.DASH_CHAT_LIMIT)
        } else {
            merged
        }
    }

    private fun trimIdSet(set: LinkedHashSet<String>) {
        while (set.size > MAX_TRACKED_IDS) {
            val it = set.iterator()
            if (it.hasNext()) {
                it.next()
                it.remove()
            } else {
                break
            }
        }
    }

    companion object {
        const val CHAT_HIGHLIGHT_MS = 30_000L
        private const val MAX_TRACKED_IDS = 200
    }
}
