package com.cgel.karoo

import android.app.Application
import android.content.Context
import android.util.Log
import com.cgel.karoo.core.ApiClient
import com.cgel.karoo.core.ContractConstants
import com.cgel.karoo.core.DashPoller
import com.cgel.karoo.core.EndReason
import com.cgel.karoo.core.HrZoneRange
import com.cgel.karoo.core.HttpTransport
import com.cgel.karoo.core.OkHttpTransport
import com.cgel.karoo.core.PoiLoader
import com.cgel.karoo.core.PowerStreamStatus
import com.cgel.karoo.core.QuickChat
import com.cgel.karoo.core.QuickChatResult
import com.cgel.karoo.core.QuickChatSender
import com.cgel.karoo.core.RideSessionController
import com.cgel.karoo.core.RouteLoader
import com.cgel.karoo.core.SessionConfig
import com.cgel.karoo.core.SessionState
import com.cgel.karoo.core.SnapshotPoller
import com.cgel.karoo.core.TelemetrySampler
import com.cgel.karoo.data.DashMetrics
import com.cgel.karoo.data.KarooFirstTransport
import com.cgel.karoo.data.KarooHttpTransport
import com.cgel.karoo.data.SharedPrefsPairingStore
import io.hammerhead.karooext.KarooSystemService
import io.hammerhead.karooext.models.DataType
import io.hammerhead.karooext.models.InRideAlert
import io.hammerhead.karooext.models.Lap
import io.hammerhead.karooext.models.OnLocationChanged
import io.hammerhead.karooext.models.OnStreamState
import io.hammerhead.karooext.models.RideState
import io.hammerhead.karooext.models.StreamState
import io.hammerhead.karooext.models.SystemNotification
import io.hammerhead.karooext.models.UserProfile
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

open class CgelApp : Application() {
    internal var graphOverride: AppGraph? = null
    private val defaultGraph: AppGraph by lazy { AppGraph(this) }
    val graph: AppGraph get() = graphOverride ?: defaultGraph

    protected open fun autoStartGraph(): Boolean = true

    override fun onCreate() {
        super.onCreate()
        if (autoStartGraph()) {
            graph.start()
        }
    }
}

val Context.graph: AppGraph get() = (applicationContext as CgelApp).graph

/**
 * 程序內唯一的狀態：Karoo 連線、配對、上傳迴圈、快照輪詢。
 * 擴充服務（Karoo 系統綁定）與畫面（車手打開）共用同一份，所以畫面關掉後上傳仍繼續。
 */
class AppGraph(
    private val app: Application,
    transportOverride: HttpTransport? = null,
) {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    val karoo = KarooSystemService(app)
    val store = SharedPrefsPairingStore(app)
    private val okHttp = OkHttpTransport()
    private val karooHttp = KarooHttpTransport(karoo)
    private val transport: HttpTransport = transportOverride ?: KarooFirstTransport(karoo, karooHttp, okHttp)
    val session = RideSessionController(store, { ApiClient(it, transport) }, config = SessionConfig())
    val poller = SnapshotPoller(session)
    val dashPoller = DashPoller(session)
    val quickChatSender = QuickChatSender(session, dashPoller)
    val dashMetrics = DashMetrics()
    /** 路線先走 Karoo（可經手機藍牙）；回應超過 MakeHttpRequest 的上限拿不到時，改直接走 Wi-Fi */
    val routeLoader = RouteLoader(
        session,
        apiFor = { ApiClient(it, transport) },
        fallbackApiFor = { ApiClient(it, okHttp) },
        log = { Log.i(TAG, it) },
    )
    val poiLoader = PoiLoader(
        session,
        apiFor = { ApiClient(it, transport) },
        fallbackApiFor = { ApiClient(it, okHttp) },
        log = { Log.i(TAG, it) },
    )

    /** 地圖要不要畫沿線地點；預設開，存 SharedPreferences */
    private val prefs = app.getSharedPreferences("cgel_settings", Context.MODE_PRIVATE)
    private val _showPois = MutableStateFlow(prefs.getBoolean("show_pois", true))
    val showPois: StateFlow<Boolean> = _showPois.asStateFlow()

    fun setShowPois(on: Boolean) {
        _showPois.value = on
        prefs.edit().putBoolean("show_pois", on).apply()
    }

    /** 自訂快速話 1..3，存在 cgel_settings，換活動或重新配對都會保留 */
    private val _customQuickChats = MutableStateFlow(
        (1..QuickChat.CUSTOM_SLOT_COUNT).map { slot ->
            QuickChat.normalizeCustomText(prefs.getString(customQuickChatKey(slot), null)).orEmpty()
        },
    )
    val customQuickChats: StateFlow<List<String>> = _customQuickChats.asStateFlow()

    fun getCustomQuickChat(slot: Int): String? {
        require(slot in 1..QuickChat.CUSTOM_SLOT_COUNT) { "slot must be 1..${QuickChat.CUSTOM_SLOT_COUNT}" }
        return QuickChat.normalizeCustomText(_customQuickChats.value[slot - 1])
    }

    fun setCustomQuickChat(slot: Int, raw: String?): String {
        require(slot in 1..QuickChat.CUSTOM_SLOT_COUNT) { "slot must be 1..${QuickChat.CUSTOM_SLOT_COUNT}" }
        val normalized = QuickChat.normalizeCustomText(raw).orEmpty()
        prefs.edit().apply {
            if (normalized.isEmpty()) remove(customQuickChatKey(slot))
            else putString(customQuickChatKey(slot), normalized)
        }.apply()
        _customQuickChats.update { list ->
            list.toMutableList().also { it[slot - 1] = normalized }
        }
        return normalized
    }

    private fun customQuickChatKey(slot: Int) = "custom_quick_chat_$slot"

    private val alertSeq = java.util.concurrent.atomic.AtomicInteger(0)
    private val quickChatInFlight = java.util.concurrent.atomic.AtomicBoolean(false)

    /** 正在看車友位置的地方（地圖圖層、地圖畫面）數量；0 就不輪詢快照 */
    private val mapDemand = MutableStateFlow(0)
    /** 正在顯示約騎儀表板欄位的數量 */
    private val dashDemand = MutableStateFlow(0)
    private val rideActive = MutableStateFlow(false)
    @Volatile private var rideRecording = false

    private val sensorConsumers = mutableListOf<String>()
    private val dashSensorConsumers = mutableListOf<String>()
    private val speedProbe = SpeedProbe()
    @Volatile private var lastLoggedPowerStatus: PowerStreamStatus? = null
    /** 僅 debug 版預覽畫面使用，用來在實機驗證多個心率區間顏色（絕不影響騎乘遙測或正式畫面） */
    @Volatile var debugPreviewHrBpm: Int? = null
    private var started = false

    @Synchronized
    fun start() {
        if (started) return
        started = true
        karoo.connect { connected -> Log.i(TAG, "karoo connected=$connected") }

        // Karoo 騎乘記錄狀態：記錄中或暫停（含自動暫停）都算在騎
        karoo.addConsumer<RideState> { state ->
            val active = state is RideState.Recording || state is RideState.Paused
            rideRecording = state is RideState.Recording
            rideActive.value = active
            if (state is RideState.Idle) {
                dashMetrics.onRideIdle()
            }
            session.setRecording(active)
        }

        // 單圈事件與車手設定檔（FTP、最大心率與心率區間）
        karoo.addConsumer<Lap> {
            dashMetrics.onLap()
        }
        karoo.addConsumer<UserProfile> { profile ->
            val hrZones = profile.heartRateZones.map { HrZoneRange(it.min, it.max) }
            dashMetrics.onUserProfile(
                ftp = profile.ftp,
                maxHr = profile.maxHr,
                heartRateZones = hrZones,
            )
            if (BuildConfig.DEBUG) {
                Log.i(
                    TAG,
                    "UserProfile ftp=${profile.ftp} maxHr=${profile.maxHr} hrZones=${hrZones.joinToString { "${it.minBpm}-${it.maxBpm}" }}",
                )
            }
        }

        scope.launch {
            session.collectSensors.collect { on -> if (on) subscribeSensors() else unsubscribeSensors() }
        }

        scope.launch {
            combine(rideActive, dashDemand) { riding, demand -> riding || demand > 0 }
                .distinctUntilChanged()
                .collect { on -> if (on) subscribeDashSensors() else unsubscribeDashSensors() }
        }

        scope.launch {
            while (isActive) {
                runCatching { session.tick() }.onFailure { Log.w(TAG, "tick failed", it) }
                delay(SessionConfig().tickMs)
            }
        }

        // 儀表板輪詢：只在上傳中（SessionState.Uploading）每 15 秒一次
        scope.launch {
            session.state
                .map { it is SessionState.Uploading }
                .distinctUntilChanged()
                .collectLatest { uploading ->
                    if (!uploading) return@collectLatest
                    while (isActive) {
                        runCatching { dashPoller.pollOnce() }.onFailure { Log.w(TAG, "dash poll failed", it) }
                        delay(ContractConstants.DASH_POLL_MS)
                    }
                }
        }

        // 儀表板欄位顯示時也要載入路線總距離（即使車手未開啟地圖圖層）
        scope.launch {
            combine(
                dashDemand.map { it > 0 }.distinctUntilChanged(),
                session.state.map {
                    (it as? SessionState.Waiting)?.pairing?.eventId
                        ?: (it as? SessionState.Uploading)?.pairing?.eventId
                }.distinctUntilChanged(),
            ) { needDash, eventId -> needDash && eventId != null }
                .distinctUntilChanged()
                .collectLatest { active ->
                    if (!active) return@collectLatest
                    while (isActive) {
                        val attempted = runCatching { routeLoader.ensureLoaded() }.getOrDefault(true)
                        val curEventId = (session.state.value as? SessionState.Waiting)?.pairing?.eventId
                            ?: (session.state.value as? SessionState.Uploading)?.pairing?.eventId
                        if (curEventId != null && routeLoader.route.value?.eventId == curEventId) {
                            return@collectLatest
                        }
                        delay(if (attempted) ROUTE_RETRY_MS else 5_000L)
                    }
                }
        }

        scope.launch {
            mapDemand.collectLatest { n ->
                if (n <= 0) return@collectLatest
                var lastRouteAttempt = 0L
                while (isActive) {
                    runCatching { poller.pollOnce() }.onFailure { Log.w(TAG, "poll failed", it) }
                    val now = System.currentTimeMillis()
                    if (now - lastRouteAttempt >= ROUTE_RETRY_MS) {
                        // 已載入時 ensureLoaded 不發請求；失敗時每 30 秒再試
                        val routeAttempted = runCatching { routeLoader.ensureLoaded() }.getOrDefault(true)
                        val poisAttempted = runCatching { poiLoader.ensureLoaded() }.getOrDefault(true)
                        if (routeAttempted || poisAttempted) lastRouteAttempt = now
                    }
                    delay(SNAPSHOT_INTERVAL_MS)
                }
            }
        }

        scope.launch { session.endedEvents.collect(::notifyEnded) }

        scope.launch {
            var wasRejected = false
            var wasUploading = false
            var wasFinished = false
            session.state.collect { s ->
                val rejected = s is SessionState.Rejected
                if (rejected && !wasRejected) notifyRejected()
                wasRejected = rejected
                val finished = s is SessionState.Finished
                if (finished && !wasFinished) notifyFinished()
                wasFinished = finished
                val uploading = s is SessionState.Uploading
                if (uploading && !wasUploading) notifyUploadStarted()
                wasUploading = uploading
                if (s is SessionState.Finished) {
                    poller.clear()
                    dashPoller.clearBlocking()
                }
                if (s is SessionState.Ended || s is SessionState.Unpaired || s is SessionState.Rejected) {
                    poller.clear()
                    dashPoller.clearBlocking()
                    routeLoader.clear()
                    poiLoader.clear()
                }
            }
        }
    }

    /** 回傳釋放函式 */
    fun acquireMap(): () -> Unit {
        mapDemand.update { it + 1 }
        var released = false
        return {
            if (!released) {
                released = true
                mapDemand.update { it - 1 }
            }
        }
    }

    /** 儀表板欄位顯示中時呼叫，回傳釋放函式 */
    fun acquireDash(): () -> Unit {
        dashDemand.update { it + 1 }
        var released = false
        return {
            if (!released) {
                released = true
                dashDemand.update { it - 1 }
            }
        }
    }

    // ───────── 感測器 ─────────

    @Synchronized
    private fun subscribeSensors() {
        if (sensorConsumers.isNotEmpty()) return
        val s = session.sampler
        val now = System::currentTimeMillis
        sensorConsumers += karoo.addConsumer<OnLocationChanged> { loc ->
            s.onLocation(loc.lat, loc.lng, loc.orientation, now())
            if (BuildConfig.DEBUG) speedProbe.onLocation(loc.lat, loc.lng, now())
        }
        sensorConsumers += stream(DataType.Type.LOCATION) { values ->
            s.onAccuracy(values?.get(DataType.Field.LOC_ACCURACY), now())
        }
        sensorConsumers += stream(DataType.Type.SPEED) { values ->
            val v = values?.get(DataType.Field.SPEED)
            s.onSpeed(v, now())
            if (BuildConfig.DEBUG) speedProbe.onKarooSpeed(v)
        }
        sensorConsumers += stream(DataType.Type.HEART_RATE) { values ->
            s.onHeartRate(values?.get(DataType.Field.HEART_RATE), now())
        }
        sensorConsumers += stream(DataType.Type.POWER) { values ->
            s.onPower(values?.get(DataType.Field.POWER), now())
        }
        sensorConsumers += stream(DataType.Type.CADENCE) { values ->
            s.onCadence(values?.get(DataType.Field.CADENCE), now())
        }
        sensorConsumers += stream(DataType.Type.PRESSURE_ELEVATION_CORRECTION) { values ->
            s.onElevation(values?.get(DataType.Field.PRESSURE_ELEVATION), now())
        }
        Log.i(TAG, "sensors subscribed")
    }

    @Synchronized
    private fun unsubscribeSensors() {
        if (sensorConsumers.isEmpty()) return
        sensorConsumers.forEach(karoo::removeConsumer)
        sensorConsumers.clear()
        Log.i(TAG, "sensors unsubscribed")
    }

    /** 本機儀表板欄位用感測器（只供車錶畫面，絕不上傳）。 */
    @Synchronized
    private fun subscribeDashSensors() {
        if (dashSensorConsumers.isNotEmpty()) return
        val now = System::currentTimeMillis
        dashSensorConsumers += karoo.addConsumer<OnLocationChanged> { loc ->
            dashMetrics.onHeading(loc.orientation?.let(TelemetrySampler::normalizeHeading), now())
        }
        dashSensorConsumers += karoo.addConsumer<OnStreamState>(OnStreamState.StartStreaming(DataType.Type.POWER)) { event ->
            val (status, watts) = when (val st = event.state) {
                StreamState.Idle -> PowerStreamStatus.IDLE to null
                StreamState.Searching -> PowerStreamStatus.SEARCHING to null
                StreamState.NotAvailable -> PowerStreamStatus.NOT_AVAILABLE to null
                is StreamState.Streaming -> PowerStreamStatus.STREAMING to st.dataPoint.values[DataType.Field.POWER]
            }
            if (BuildConfig.DEBUG && status != lastLoggedPowerStatus) {
                lastLoggedPowerStatus = status
                Log.i("cgel-power", "POWER stream state=$status watts=$watts")
            }
            dashMetrics.onPowerStream(status, watts, now(), isRecording = rideRecording)
        }
        dashSensorConsumers += stream(DataType.Type.SPEED) { values ->
            dashMetrics.onSpeed(values?.get(DataType.Field.SPEED), now())
        }
        dashSensorConsumers += stream(DataType.Type.ELEVATION_GRADE) { values ->
            dashMetrics.onGrade(values?.get(DataType.Field.ELEVATION_GRADE), now())
        }
        dashSensorConsumers += stream(DataType.Type.HEART_RATE) { values ->
            dashMetrics.onHeartRate(values?.get(DataType.Field.HEART_RATE), now())
        }
        dashSensorConsumers += stream(DataType.Type.CADENCE) { values ->
            dashMetrics.onCadence(values?.get(DataType.Field.CADENCE), now())
        }
        dashSensorConsumers += stream(DataType.Type.DISTANCE) { values ->
            dashMetrics.onDistance(values?.get(DataType.Field.DISTANCE))
        }
        dashSensorConsumers += stream(DataType.Type.ELAPSED_TIME) { values ->
            dashMetrics.onElapsedTime(values?.get(DataType.Field.ELAPSED_TIME))
        }
        dashSensorConsumers += stream(DataType.Type.ELAPSED_TIME_LAP) { values ->
            val raw = values?.get(DataType.Field.ELAPSED_TIME)
                ?: values?.get(DataType.Field.SINGLE)
                ?: values?.values?.firstOrNull()
            dashMetrics.onLapElapsedTime(raw)
        }
        Log.i(TAG, "dash sensors subscribed")
    }

    @Synchronized
    private fun unsubscribeDashSensors() {
        if (dashSensorConsumers.isEmpty()) return
        dashSensorConsumers.forEach(karoo::removeConsumer)
        dashSensorConsumers.clear()
        Log.i(TAG, "dash sensors unsubscribed")
    }

    /** 感測器沒在送（搜尋中、無此裝置）時回傳 null，取樣器會把那個欄位清掉 */
    private fun stream(typeId: String, onValues: (Map<String, Double>?) -> Unit): String =
        karoo.addConsumer<OnStreamState>(OnStreamState.StartStreaming(typeId)) { event ->
            onValues((event.state as? StreamState.Streaming)?.dataPoint?.values)
        }

    // ───────── 提示 ─────────

    private fun notifyEnded(reason: EndReason) {
        val detail = when (reason) {
            EndReason.SERVER -> "主辦人的伺服器已結束活動，已停止回傳位置與數據"
            EndReason.TIME_UP -> "已到活動結束時間，已停止回傳位置與數據"
        }
        karoo.dispatch(
            InRideAlert(
                id = "cgel-ended",
                icon = R.drawable.ic_extension,
                title = "約騎活動已結束",
                detail = detail,
                autoDismissMs = 20_000,
                backgroundColor = R.color.alert_bg,
                textColor = R.color.alert_text,
            ),
        )
        karoo.dispatch(
            SystemNotification(
                id = "cgel-ended",
                message = "約騎活動已結束",
                subText = "已停止回傳位置與數據",
                style = SystemNotification.Style.EVENT,
            ),
        )
    }

    /** 開始回傳的提示：只有畫面，不發聲（使用者決定） */
    private fun notifyUploadStarted() {
        Log.i(TAG, "upload started")
        karoo.dispatch(
            InRideAlert(
                id = "cgel-uploading",
                icon = R.drawable.ic_extension,
                title = "約騎：開始回傳位置",
                detail = session.pairing?.event?.title,
                autoDismissMs = 5_000,
                backgroundColor = R.color.info_bg,
                textColor = R.color.alert_text,
            ),
        )
    }

    private fun notifyRejected() {
        karoo.dispatch(
            SystemNotification(
                id = "cgel-rejected",
                message = "約騎配對失效",
                subText = "已停止上傳，請在擴充設定重新配對",
                style = SystemNotification.Style.ERROR,
            ),
        )
    }

    private fun notifyFinished() {
        karoo.dispatch(
            InRideAlert(
                id = "cgel-finished",
                icon = R.drawable.ic_extension,
                title = "已完成約騎",
                detail = "已停止回傳位置與數據；手機按「繼續騎」後可在本擴充按「繼續上傳」",
                autoDismissMs = 15_000,
                backgroundColor = R.color.info_bg,
                textColor = R.color.alert_text,
            ),
        )
    }

    /**
     * 快速發話（BonusAction 呼叫）：只送一次、絕不重送，結果以短暫 InRideAlert（1.5 秒）回饋車手。
     */
    fun triggerQuickChat(quickId: String) {
        sendChatAction(label = quickId) { quickChatSender.send(quickId = quickId) }
    }

    /**
     * 自訂快速發話（BonusAction 呼叫）：未設定時提醒去設定畫面填寫，不發請求。
     */
    fun triggerCustomQuickChat(slot: Int) {
        val text = getCustomQuickChat(slot)
        sendChatAction(
            label = "custom-$slot",
            unsetTitle = "自訂快速話 $slot 還沒設定",
            unsetDetail = "請到 CycleEagleEye 的設定填寫",
        ) { quickChatSender.send(text = text) }
    }

    private fun sendChatAction(
        label: String,
        unsetTitle: String = "快速發話還沒設定",
        unsetDetail: String? = null,
        block: suspend () -> QuickChatResult,
    ) {
        if (!quickChatInFlight.compareAndSet(false, true)) return
        val dismissMs = QuickChatSender.CONFIRM_ALERT_DISMISS_MS
        scope.launch {
            try {
                when (val result = block()) {
                    is QuickChatResult.Sent -> {
                        Log.i(TAG, "quick chat sent: $label")
                        karoo.dispatch(
                            InRideAlert(
                                id = "cgel-quick-${alertSeq.incrementAndGet()}",
                                icon = R.drawable.ic_extension,
                                title = "已送出：${result.message.text}",
                                detail = null,
                                autoDismissMs = dismissMs,
                                backgroundColor = R.color.quick_ok_bg,
                                textColor = R.color.alert_text,
                            ),
                        )
                    }
                    QuickChatResult.NotConfigured -> {
                        Log.i(TAG, "quick chat skipped (not configured): $label")
                        karoo.dispatch(
                            InRideAlert(
                                id = "cgel-quick-${alertSeq.incrementAndGet()}",
                                icon = R.drawable.ic_extension,
                                title = unsetTitle,
                                detail = unsetDetail,
                                autoDismissMs = dismissMs,
                                backgroundColor = R.color.alert_bg,
                                textColor = R.color.alert_text,
                            ),
                        )
                    }
                    QuickChatResult.NoActiveRide -> {
                        Log.i(TAG, "quick chat skipped (no active ride): $label")
                        karoo.dispatch(
                            InRideAlert(
                                id = "cgel-quick-${alertSeq.incrementAndGet()}",
                                icon = R.drawable.ic_extension,
                                title = "沒有進行中的約騎",
                                detail = null,
                                autoDismissMs = dismissMs,
                                backgroundColor = R.color.alert_bg,
                                textColor = R.color.alert_text,
                            ),
                        )
                    }
                    is QuickChatResult.Failed -> {
                        Log.w(TAG, "quick chat failed ($label): ${result.failure}")
                        karoo.dispatch(
                            InRideAlert(
                                id = "cgel-quick-${alertSeq.incrementAndGet()}",
                                icon = R.drawable.ic_extension,
                                title = "發送失敗",
                                detail = result.userMessage,
                                autoDismissMs = dismissMs,
                                backgroundColor = R.color.alert_bg,
                                textColor = R.color.alert_text,
                            ),
                        )
                    }
                }
            } finally {
                quickChatInFlight.set(false)
            }
        }
    }

    companion object {
        const val TAG = "cgel"
        const val SNAPSHOT_INTERVAL_MS = 5_000L
        const val ROUTE_RETRY_MS = 30_000L
    }
}

/**
 * 只在 debug 版：每 10 秒把 Karoo SPEED 原始值與 GPS 位移推得的速度（m/s）一起寫進 logcat，
 * 用來確認 SPEED 的單位（`adb logcat -s cgel-speed`）。
 */
private class SpeedProbe {
    private var lastLat = Double.NaN
    private var lastLng = Double.NaN
    private var lastAt = 0L
    private var gpsMps = Double.NaN
    private var lastLog = 0L

    @Synchronized
    fun onLocation(lat: Double, lng: Double, at: Long) {
        if (!lastLat.isNaN() && at > lastAt) {
            val d = com.cgel.karoo.core.RouteLoader.approxDistanceM(lastLat to lastLng, lat to lng)
            gpsMps = d / ((at - lastAt) / 1000.0)
        }
        lastLat = lat
        lastLng = lng
        lastAt = at
    }

    @Synchronized
    fun onKarooSpeed(raw: Double?) {
        val now = System.currentTimeMillis()
        if (raw == null || now - lastLog < 10_000) return
        lastLog = now
        Log.i("cgel-speed", "karoo SPEED raw=%.2f gps≈%.2f m/s (%.1f km/h)".format(raw, gpsMps, gpsMps * 3.6))
    }
}
