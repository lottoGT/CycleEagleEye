package com.cgel.karoo.core

import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.Serializable
import kotlin.math.max

/** 配對結果，存在裝置私有儲存。 */
@Serializable
data class Pairing(
    val serverUrl: String,
    val eventId: String,
    val riderToken: String,
    val rider: Rider,
    val event: RideEvent,
)

/** 持久化。Android 端用 SharedPreferences（app 私有），測試用記憶體實作。 */
interface PairingStore {
    fun load(): Pairing?
    fun save(pairing: Pairing?)

    /** 已結束的活動 id，重開機也不會再恢復上傳。 */
    fun isEnded(eventId: String): Boolean
    fun markEnded(eventId: String)

    /** 記住上次輸入的伺服器網址，換活動或重開時不用重打。 */
    var lastServerUrl: String
        get() = ""
        set(_) {}
}

class InMemoryPairingStore(private var pairing: Pairing? = null) : PairingStore {
    private val ended = mutableSetOf<String>()
    override var lastServerUrl: String = ""
    override fun load() = pairing
    override fun save(pairing: Pairing?) {
        this.pairing = pairing
    }
    override fun isEnded(eventId: String) = eventId in ended
    override fun markEnded(eventId: String) {
        ended += eventId
    }
}

enum class WaitReason {
    /** Karoo 沒有在記錄騎乘 */
    NOT_RECORDING,
    /** 還沒到活動開始前 30 分鐘 */
    BEFORE_WINDOW,
    /** 伺服器回 ride_not_live，等一下再試 */
    NOT_LIVE,
}

enum class EndReason {
    /** 伺服器回 ride_ended，或快照狀態為 ended */
    SERVER,
    /** 車錶自己的時鐘到了 endsAt */
    TIME_UP,
}

sealed class SessionState {
    data object Unpaired : SessionState()

    sealed class Active : SessionState() {
        abstract val pairing: Pairing
    }

    /** 已配對、還不上傳 */
    data class Waiting(override val pairing: Pairing, val reason: WaitReason, val pending: Int) : Active()

    /** 上傳中。offline = 最近一次送出失敗，資料暫存在記憶體 */
    data class Uploading(
        override val pairing: Pairing,
        val pending: Int,
        val offline: Boolean,
        val lastAcceptedAt: Long?,
        val dropped: Long,
        val offlineSince: Long? = null,
    ) : Active()

    /** 伺服器拒絕這個 token（被主辦人移除或配對失效），需要重新配對 */
    data class Rejected(override val pairing: Pairing, val message: String) : Active()

    /** 車手已完成約騎：不取樣、不上傳、不自動輪詢；可手動點「繼續上傳」重試 */
    data class Finished(override val pairing: Pairing) : Active()

    /** 活動結束：不取樣、不上傳、不輪詢 */
    data class Ended(override val pairing: Pairing, val reason: EndReason) : Active()
}

sealed class PairOutcome {
    data class Success(val pairing: Pairing) : PairOutcome()
    data object InvalidUrl : PairOutcome()
    data object InvalidCode : PairOutcome()
    data object NotFound : PairOutcome()
    data class Failed(val message: String) : PairOutcome()
}

sealed class ResumeOutcome {
    data object Resumed : ResumeOutcome()
    data object StillFinished : ResumeOutcome()
    data object Ended : ResumeOutcome()
    data object Rejected : ResumeOutcome()
    data class Failed(val message: String) : ResumeOutcome()
}

data class SessionConfig(
    val tickMs: Long = 2_500,
    val bufferCapacity: Int = 1200,
    val notLiveRetryMs: Long = 60_000,
    val maxBatchesPerTick: Int = 4,
)

/**
 * 車錶端的狀態機與上傳迴圈，不依賴 Android。
 *
 * 由外部每 [SessionConfig.tickMs] 呼叫一次 [tick]（Android 服務裡的協程，測試裡直接呼叫）。
 * 隱私承諾：進入 [SessionState.Ended] 後 [collectSensors] 為 false、取樣器拒收輸入、暫存清空，
 * 之後的 [tick] 不會發出任何請求。到 `event.endsAt` 時即使連不上伺服器也會自己結束。
 */
class RideSessionController(
    private val store: PairingStore,
    private val apiFor: (serverUrl: String) -> ApiClient,
    private val clock: () -> Long = System::currentTimeMillis,
    private val config: SessionConfig = SessionConfig(),
    backoff: Backoff = Backoff(),
) {
    val sampler = TelemetrySampler()
    private val buffer = TelemetryBuffer(config.bufferCapacity)
    private val backoff = backoff
    private val mutex = Mutex()

    private val _state = MutableStateFlow<SessionState>(SessionState.Unpaired)
    val state: StateFlow<SessionState> = _state.asStateFlow()

    /** Android 端依這個值訂閱或取消 Karoo 的感測器資料流 */
    private val _collectSensors = MutableStateFlow(false)
    val collectSensors: StateFlow<Boolean> = _collectSensors.asStateFlow()

    private val _ended = MutableSharedFlow<EndReason>(extraBufferCapacity = 4)
    /** 每次進入 Ended 發一次，用來提示車手 */
    val endedEvents: SharedFlow<EndReason> = _ended.asSharedFlow()

    private val _shareMetricsPending = MutableStateFlow(false)
    val shareMetricsPending: StateFlow<Boolean> = _shareMetricsPending.asStateFlow()

    @Volatile private var recording = false
    private var nextAttemptAt = 0L
    private var notLiveUntil = 0L
    private var lastAcceptedAt: Long? = null
    private var offline = false
    private var offlineSinceAt: Long? = null

    /** serverTime - 本機時間；只用來「提早」判定結束，不會延後 */
    @Volatile private var serverAheadMs = 0L

    init {
        val saved = store.load()
        if (saved != null) {
            _state.value = if (saved.rider.finishedAt != null) {
                SessionState.Finished(saved)
            } else {
                SessionState.Waiting(saved, WaitReason.NOT_RECORDING, 0)
            }
            evaluateEnd(saved)
        }
    }

    val pairing: Pairing? get() = (_state.value as? SessionState.Active)?.pairing

    fun api(): ApiClient? = pairing?.let { apiFor(it.serverUrl) }

    val isEnded: Boolean get() = _state.value is SessionState.Ended

    // ───────── 配對 ─────────

    suspend fun pair(serverUrlInput: String, pairingCodeInput: String): PairOutcome {
        val url = ServerUrl.normalize(serverUrlInput) ?: return PairOutcome.InvalidUrl
        val code = pairingCodeInput.filter { !it.isWhitespace() }
        if (!PAIRING_CODE.matches(code)) return PairOutcome.InvalidCode
        store.lastServerUrl = url
        val outcome = when (val r = apiFor(url).pair(code)) {
            is ApiResult.Ok -> PairOutcome.Success(
                Pairing(url, r.value.eventId, r.value.riderToken, r.value.rider, r.value.event),
            )
            is ApiResult.HttpError ->
                if (r.status == 404 || r.code == ErrorCodes.PAIRING_NOT_FOUND) PairOutcome.NotFound
                else PairOutcome.Failed(r.message)
            is ApiResult.NetworkError -> PairOutcome.Failed(r.message)
        }
        if (outcome is PairOutcome.Success) {
            mutex.withLock {
                resetUploadState()
                store.save(outcome.pairing)
                if (outcome.pairing.rider.finishedAt != null) {
                    _state.value = SessionState.Finished(outcome.pairing)
                    evaluateEnd(outcome.pairing)
                } else {
                    _state.value = SessionState.Waiting(outcome.pairing, WaitReason.NOT_RECORDING, 0)
                    evaluateEnd(outcome.pairing)
                    if (!isEnded) evaluateLocked(clock())
                }
            }
        }
        return outcome
    }

    /** 解除目前活動的配對，保留伺服器網址並直接配對新活動。 */
    suspend fun switchEvent(serverUrlInput: String, pairingCodeInput: String): PairOutcome {
        val url = ServerUrl.normalize(serverUrlInput) ?: return PairOutcome.InvalidUrl
        val code = pairingCodeInput.filter { !it.isWhitespace() }
        if (!PAIRING_CODE.matches(code)) return PairOutcome.InvalidCode
        unpair()
        return pair(url, code)
    }

    suspend fun unpair() = mutex.withLock {
        resetUploadState()
        store.save(null)
        _state.value = SessionState.Unpaired
    }

    // ───────── 外部輸入 ─────────

    /** Karoo 的 RideState：Recording（或暫停中）視為在騎 */
    fun setRecording(value: Boolean) {
        recording = value
        val s = _state.value
        if (s is SessionState.Waiting || s is SessionState.Uploading) {
            evaluateState(clock())
        }
    }

    /** 快照輪詢的結果：同步伺服器時鐘、shareMetrics 與活動狀態 */
    fun onSnapshot(snapshot: RoomSnapshot) {
        val p = pairing ?: return
        if (snapshot.eventId != p.eventId) return
        serverAheadMs = max(0L, snapshot.serverTime - clock())
        var latestPairing = p
        val me = snapshot.riders.firstOrNull { it.id == p.rider.id }
        if (me != null) {
            val privacyChanged = me.shareMetrics != p.rider.shareMetrics ||
                me.heartRateShared != p.rider.heartRateShared ||
                me.powerShared != p.rider.powerShared
            val finishedChanged = me.finishedAt != p.rider.finishedAt
            if ((!_shareMetricsPending.value && privacyChanged) || finishedChanged) {
                latestPairing = p.copy(
                    rider = p.rider.copy(
                        shareMetrics = if (!_shareMetricsPending.value && privacyChanged) me.shareMetrics else p.rider.shareMetrics,
                        shareHeartRate = if (!_shareMetricsPending.value && privacyChanged) me.heartRateShared else p.rider.shareHeartRate,
                        sharePower = if (!_shareMetricsPending.value && privacyChanged) me.powerShared else p.rider.sharePower,
                        finishedAt = me.finishedAt,
                    ),
                )
                updatePairing(latestPairing)
            }
        }
        if (snapshot.status == EventStatus.ENDED) {
            end(EndReason.SERVER)
        } else {
            if (snapshot.endsAt != latestPairing.event.endsAt) {
                // 主辦人延長或提早結束
                latestPairing = latestPairing.copy(event = latestPairing.event.copy(endsAt = snapshot.endsAt))
                updatePairing(latestPairing)
                evaluateEnd(pairing ?: return)
            }
            if (!isEnded && me?.finishedAt != null && _state.value !is SessionState.Finished) {
                finishRider(latestPairing)
            }
        }
    }

    /** 儀表板輪詢的結果：同步伺服器時鐘、startsAt／endsAt、FTP 與活動／完騎狀態。 */
    fun onDash(dash: RiderDashResponse) {
        val p = pairing ?: return
        serverAheadMs = max(0L, dash.serverTime - clock())
        var latestPairing = p
        val eventChanged = dash.startsAt != p.event.startsAt || dash.endsAt != p.event.endsAt
        val ftpChanged = dash.ftpW > 0.0 && dash.ftpW != p.rider.ftpW
        if (eventChanged || ftpChanged) {
            latestPairing = p.copy(
                event = if (eventChanged) p.event.copy(startsAt = dash.startsAt, endsAt = dash.endsAt) else p.event,
                rider = if (ftpChanged) p.rider.copy(ftpW = dash.ftpW) else p.rider,
            )
            updatePairing(latestPairing)
        }
        if (dash.status == EventStatus.ENDED) {
            end(EndReason.SERVER)
            return
        }
        evaluateEnd(latestPairing)
        if (isEnded) return
        if (dash.finished && _state.value !is SessionState.Finished) {
            finishRider(latestPairing)
            return
        }
        if (eventChanged) {
            evaluateState(clock())
        }
    }

    fun onAuthRejected(message: String) {
        while (true) {
            val s = _state.value
            if (s !is SessionState.Active || s is SessionState.Ended || s is SessionState.Rejected) return
            if (_state.compareAndSet(s, SessionState.Rejected(s.pairing, message))) {
                stopCollecting()
                return
            }
        }
    }

    /** 車手在手機按「完成約騎」後停止取樣與上傳（保留活動與配對，可在手機「繼續騎」後按「繼續上傳」恢復）。 */
    fun finishRider(updatedPairing: Pairing? = null) {
        while (true) {
            val s = _state.value
            if (s !is SessionState.Active || s is SessionState.Ended || s is SessionState.Rejected || s is SessionState.Finished) return
            val nextPairing = updatedPairing ?: s.pairing.let {
                if (it.rider.finishedAt != null) it
                else it.copy(rider = it.rider.copy(finishedAt = clock()))
            }
            if (_state.compareAndSet(s, SessionState.Finished(nextPairing))) {
                stopCollecting(clearBuffer = true)
                store.save(nextPairing)
                return
            }
        }
    }

    /** 車手點「繼續上傳」時查詢伺服器快照；若手機已按「繼續騎」（finishedAt == null）則恢復上傳。 */
    suspend fun resume(): ResumeOutcome {
        val current = _state.value as? SessionState.Finished ?: return ResumeOutcome.Resumed
        val p = current.pairing
        return when (val r = apiFor(p.serverUrl).snapshot(p.eventId, p.riderToken)) {
            is ApiResult.Ok -> {
                val snap = r.value
                serverAheadMs = max(0L, snap.serverTime - clock())
                if (snap.status == EventStatus.ENDED) {
                    end(EndReason.SERVER)
                    return ResumeOutcome.Ended
                }
                val me = snap.riders.firstOrNull { it.id == p.rider.id }
                if (me?.finishedAt != null) {
                    return ResumeOutcome.StillFinished
                }
                mutex.withLock {
                    val latest = _state.value as? SessionState.Finished ?: return@withLock
                    if (latest.pairing.eventId != p.eventId || latest.pairing.riderToken != p.riderToken) return@withLock
                    val nextRider = (me ?: latest.pairing.rider).copy(finishedAt = null)
                    val nextPairing = latest.pairing.copy(
                        rider = nextRider,
                        event = latest.pairing.event.copy(endsAt = snap.endsAt),
                    )
                    backoff.reset()
                    nextAttemptAt = 0
                    notLiveUntil = 0
                    offline = false
                    offlineSinceAt = null
                    store.save(nextPairing)
                    _state.value = SessionState.Waiting(nextPairing, WaitReason.NOT_RECORDING, 0)
                    evaluateEnd(nextPairing)
                    if (!isEnded) evaluateLocked(clock())
                }
                if (isEnded) ResumeOutcome.Ended else ResumeOutcome.Resumed
            }
            is ApiResult.HttpError -> when {
                r.code == ErrorCodes.RIDE_ENDED -> {
                    end(EndReason.SERVER)
                    ResumeOutcome.Ended
                }
                r.status == 401 || r.status == 403 || r.status == 404 -> {
                    onAuthRejected(r.message)
                    ResumeOutcome.Rejected
                }
                else -> ResumeOutcome.Failed(r.message)
            }
            is ApiResult.NetworkError -> ResumeOutcome.Failed(r.message)
        }
    }

    /**
     * 立即結束。可由快照、上傳回應、或時間到觸發；重複呼叫無副作用。
     * 先把狀態換成 Ended 再關感測器，與 [evaluateLocked] 的順序相反，
     * 所以兩邊同時發生時最後一定是關閉的。
     */
    fun end(reason: EndReason) {
        while (true) {
            val s = _state.value
            if (s !is SessionState.Active || s is SessionState.Ended) return
            if (_state.compareAndSet(s, SessionState.Ended(s.pairing, reason))) {
                stopCollecting()
                store.markEnded(s.pairing.eventId)
                _ended.tryEmit(reason)
                return
            }
        }
    }

    // ───────── 上傳迴圈 ─────────

    /** 取樣一次，必要時送出暫存。 */
    suspend fun tick() = mutex.withLock {
        val now = clock()
        val p = (_state.value as? SessionState.Active)?.pairing ?: return@withLock
        if (_state.value is SessionState.Ended || _state.value is SessionState.Rejected) return@withLock
        evaluateEnd(p)
        if (isEnded || _state.value is SessionState.Finished) return@withLock
        evaluateLocked(now)

        if (_state.value is SessionState.Uploading) {
            sampler.sample(now)?.let(buffer::add)
        }
        if (buffer.size > 0 && now >= nextAttemptAt && notLiveUntil <= now) {
            flush(p)
        }
        publish()
    }

    private suspend fun flush(p: Pairing) {
        val api = apiFor(p.serverUrl)
        repeat(config.maxBatchesPerTick) {
            if (isEnded || _state.value is SessionState.Rejected || _state.value is SessionState.Finished) return
            val batch = buffer.peekOldest(ContractConstants.MAX_REPORTS_PER_BATCH)
            if (batch.isEmpty()) return
            when (val r = api.uploadTelemetry(p.eventId, p.riderToken, batch)) {
                is ApiResult.Ok -> {
                    buffer.removeSent(batch)
                    backoff.reset()
                    offline = false
                    offlineSinceAt = null
                    lastAcceptedAt = clock()
                    if (r.value.status == EventStatus.ENDED) {
                        end(EndReason.SERVER)
                        return
                    }
                }
                is ApiResult.HttpError -> {
                    handleHttpError(r, batch)
                    return
                }
                is ApiResult.NetworkError -> {
                    val now = clock()
                    offline = true
                    offlineSinceAt = now
                    nextAttemptAt = now + backoff.nextDelayMs()
                    return
                }
            }
        }
    }

    private fun handleHttpError(r: ApiResult.HttpError, batch: List<TelemetryReport>) {
        when {
            r.code == ErrorCodes.RIDE_ENDED -> end(EndReason.SERVER)
            r.code == ErrorCodes.RIDER_FINISHED -> finishRider()
            r.code == ErrorCodes.RIDE_NOT_LIVE -> {
                // 開始前的點伺服器不收，留著也沒用
                buffer.clear()
                notLiveUntil = clock() + config.notLiveRetryMs
                backoff.reset()
                offline = false
                offlineSinceAt = null
                evaluateLocked(clock())
            }
            r.status == 401 || r.status == 403 || r.status == 404 -> onAuthRejected(r.message)
            r.status in 400..499 -> {
                // 這批本身有問題（例如契約不符），丟掉避免卡住後面的資料
                buffer.removeSent(batch)
                offline = false
                offlineSinceAt = null
            }
            else -> {
                // 5xx 或代理錯誤：保留，退避重試
                val now = clock()
                offline = true
                offlineSinceAt = now
                nextAttemptAt = now + backoff.nextDelayMs()
            }
        }
    }

    // ───────── 公開心率與功率 ─────────

    /**
     * 呼叫 PATCH，成功才改變保存的值；失敗時 [Pairing.rider.shareMetrics] 保持原值，
     * UI 綁這個值，開關自然回到實際狀態。回傳最終（實際）的值。
     */
    suspend fun setShareMetrics(desired: Boolean): Boolean {
        val p = pairing ?: return false
        if (isEnded) return p.rider.shareMetrics
        _shareMetricsPending.value = true
        try {
            return when (val r = apiFor(p.serverUrl).setShareMetrics(p.eventId, p.riderToken, desired)) {
                is ApiResult.Ok -> {
                    val latest = pairing ?: return r.value
                    updatePairing(latest.copy(rider = latest.rider.copy(shareMetrics = r.value, shareHeartRate = r.value, sharePower = r.value)))
                    r.value
                }
                is ApiResult.HttpError -> {
                    if (r.code == ErrorCodes.RIDE_ENDED) end(EndReason.SERVER)
                    else if (r.status == 401 || r.status == 403) onAuthRejected(r.message)
                    pairing?.rider?.shareMetrics ?: p.rider.shareMetrics
                }
                is ApiResult.NetworkError -> pairing?.rider?.shareMetrics ?: p.rider.shareMetrics
            }
        } finally {
            _shareMetricsPending.value = false
        }
    }

    /**
     * 分開設定心率與功率。成功才改變保存的值；失敗時保持原值，UI 綁這個值，開關自然回到實際狀態。
     * 回傳最終（實際）的 (心率, 功率)。
     */
    suspend fun setPrivacy(shareHeartRate: Boolean, sharePower: Boolean): Pair<Boolean, Boolean> {
        val p = pairing ?: return false to false
        val current = p.rider.heartRateShared to p.rider.powerShared
        if (isEnded) return current
        _shareMetricsPending.value = true
        try {
            return when (val r = apiFor(p.serverUrl).setPrivacy(p.eventId, p.riderToken, shareHeartRate, sharePower)) {
                is ApiResult.Ok -> {
                    val latest = pairing ?: return r.value
                    val (hr, power) = r.value
                    updatePairing(
                        latest.copy(rider = latest.rider.copy(shareHeartRate = hr, sharePower = power, shareMetrics = hr && power)),
                    )
                    r.value
                }
                is ApiResult.HttpError -> {
                    if (r.code == ErrorCodes.RIDE_ENDED) end(EndReason.SERVER)
                    else if (r.status == 401 || r.status == 403) onAuthRejected(r.message)
                    pairing?.rider?.let { it.heartRateShared to it.powerShared } ?: current
                }
                is ApiResult.NetworkError -> pairing?.rider?.let { it.heartRateShared to it.powerShared } ?: current
            }
        } finally {
            _shareMetricsPending.value = false
        }
    }

    // ───────── 內部 ─────────

    private fun evaluateEnd(p: Pairing) {
        if (_state.value is SessionState.Ended) return
        val now = clock() + serverAheadMs
        if (store.isEnded(p.eventId)) {
            end(EndReason.SERVER)
        } else if (p.event.status == EventStatus.ENDED) {
            end(EndReason.SERVER)
        } else if (now >= p.event.endsAt) {
            end(EndReason.TIME_UP)
        }
    }

    private fun evaluateState(now: Long) {
        // setRecording 從感測器執行緒呼叫，不拿 mutex：只更新狀態，不做 I/O
        val s = _state.value
        if (s !is SessionState.Waiting && s !is SessionState.Uploading) return
        evaluateLocked(now)
    }

    private fun evaluateLocked(now: Long) {
        while (true) {
            val s = _state.value
            if (s !is SessionState.Waiting && s !is SessionState.Uploading) return
            val p = s.pairing
            val reason = when {
                !recording -> WaitReason.NOT_RECORDING
                now < p.event.startsAt - ContractConstants.ACCEPT_BEFORE_START_MS -> WaitReason.BEFORE_WINDOW
                notLiveUntil > now -> WaitReason.NOT_LIVE
                else -> null
            }
            val next = if (reason == null) uploadingState(p) else SessionState.Waiting(p, reason, buffer.size)
            if (!_state.compareAndSet(s, next)) continue
            if (reason == null) {
                sampler.accepting = true
                _collectSensors.value = true
                // 期間若被 end() 或 setRecording(false) 搶先，撤回
                val after = _state.value
                if (after !is SessionState.Uploading) stopCollecting(clearBuffer = after is SessionState.Ended)
            } else {
                stopCollecting(clearBuffer = false)
            }
            return
        }
    }

    private fun publish() {
        _state.update { s ->
            when (s) {
                is SessionState.Uploading -> uploadingState(s.pairing)
                is SessionState.Waiting -> s.copy(pending = buffer.size)
                else -> s
            }
        }
    }

    private fun uploadingState(p: Pairing) =
        SessionState.Uploading(p, buffer.size, offline, lastAcceptedAt, buffer.dropped, offlineSinceAt)

    private fun stopCollecting(clearBuffer: Boolean = true) {
        _collectSensors.value = false
        sampler.accepting = false
        if (clearBuffer) buffer.clear()
    }

    private fun updatePairing(p: Pairing) {
        store.save(p)
        _state.update { s ->
            when (s) {
                is SessionState.Waiting -> s.copy(pairing = p)
                is SessionState.Uploading -> s.copy(pairing = p)
                is SessionState.Rejected -> s.copy(pairing = p)
                is SessionState.Finished -> s.copy(pairing = p)
                is SessionState.Ended -> s.copy(pairing = p)
                SessionState.Unpaired -> SessionState.Unpaired
            }
        }
    }

    private fun resetUploadState() {
        stopCollecting()
        backoff.reset()
        nextAttemptAt = 0
        notLiveUntil = 0
        lastAcceptedAt = null
        offline = false
        offlineSinceAt = null
        serverAheadMs = 0
    }

    /** 測試用 */
    internal val pendingCount: Int get() = buffer.size

    companion object {
        val PAIRING_CODE = Regex("^\\d{6}$")
    }
}
