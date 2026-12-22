package com.cgel.karoo.core

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sqrt

/** 地圖與儀表板用的路線形狀。points 為空 = 活動沒有路線（不是載入失敗）；totalDistanceM 取路線最後一點的 distM。 */
data class RouteShape(
    val eventId: String,
    val name: String?,
    val points: List<Pair<Double, Double>>,
    val totalDistanceM: Double? = null,
)

/**
 * 每個活動只載入一次路線，抽稀後給車友地圖畫。
 * 失敗（斷線、5xx）不快取，下次 [ensureLoaded] 再試；活動沒有路線則快取為空形狀，不再問。
 *
 * 先用 [apiFor]（車錶上是 Karoo 的 MakeHttpRequest，可經手機藍牙），會要求伺服器最多回傳
 * [primaryMaxPoints] 點；拿不到（斷線、回應太大被截斷而解析失敗）時再用 [fallbackApiFor]（直接走
 * Wi-Fi，沒有大小上限）。
 */
class RouteLoader(
    private val session: RideSessionController,
    private val apiFor: (serverUrl: String) -> ApiClient,
    private val fallbackApiFor: ((serverUrl: String) -> ApiClient)? = null,
    private val primaryMaxPoints: Int = PRIMARY_MAX_POINTS,
    private val maxPoints: Int = 1500,
    private val log: (String) -> Unit = {},
) {
    private val mutex = Mutex()
    private val _route = MutableStateFlow<RouteShape?>(null)
    val route: StateFlow<RouteShape?> = _route.asStateFlow()

    private val _lastError = MutableStateFlow<String?>(null)
    val lastError: StateFlow<String?> = _lastError.asStateFlow()

    /** 回傳是否真的發出請求 */
    suspend fun ensureLoaded(): Boolean = mutex.withLock {
        val state = session.state.value
        if (state !is SessionState.Waiting && state !is SessionState.Uploading) {
            _route.value = null
            _lastError.value = null
            return@withLock false
        }
        val p = state.pairing
        if (_route.value?.eventId == p.eventId) return@withLock false
        if (p.event.routeId == null) {
            _route.value = RouteShape(p.eventId, null, emptyList())
            _lastError.value = null
            return@withLock false
        }
        var r = apiFor(p.serverUrl).eventRoute(p.eventId, p.riderToken, primaryMaxPoints)
        if (r is ApiResult.NetworkError && fallbackApiFor != null) {
            log("route via primary failed (${r.message}), trying fallback")
            r = fallbackApiFor.invoke(p.serverUrl).eventRoute(p.eventId, p.riderToken)
        }
        when (r) {
            is ApiResult.Ok -> {
                val route = r.value
                val pts = route?.points?.map { it.lat to it.lng }.orEmpty()
                val totalDistanceM = route?.points?.lastOrNull()?.distM?.takeIf { it.isFinite() && it > 0.0 }
                log("route loaded: ${pts.size} points, totalDistanceM=$totalDistanceM")
                _lastError.value = null
                _route.value = RouteShape(p.eventId, route?.name, thin(pts, maxPoints), totalDistanceM)
            }
            is ApiResult.HttpError -> {
                _lastError.value = r.message
                if (r.status == 401 || r.status == 403) session.onAuthRejected(r.message)
                if (r.code == ErrorCodes.RIDE_ENDED) session.end(EndReason.SERVER)
            }
            is ApiResult.NetworkError -> {
                _lastError.value = r.message
            }
        }
        true
    }

    fun clear() {
        _route.value = null
        _lastError.value = null
    }

    companion object {
        /** 1000 點 × 約 77 bytes ≈ 77 KB，留餘裕在 Karoo 100 KB 上限之內 */
        const val PRIMARY_MAX_POINTS = 1000

        /**
         * 以距離抽稀：相鄰保留點至少相隔 minGap 公尺，起點與終點一定保留。
         * 點數仍超過上限就把間距加倍再來。只刪點，不移動、不補點。
         */
        fun thin(points: List<Pair<Double, Double>>, maxPoints: Int, startGapM: Double = 5.0): List<Pair<Double, Double>> {
            if (points.size <= maxPoints) return points
            var gap = startGapM
            while (true) {
                val out = ArrayList<Pair<Double, Double>>()
                out += points.first()
                for (i in 1 until points.size - 1) {
                    if (approxDistanceM(out.last(), points[i]) >= gap) out += points[i]
                }
                out += points.last()
                if (out.size <= maxPoints) return out
                gap *= 2
            }
        }

        /** 等距長方投影的近似距離，抽稀用夠準 */
        fun approxDistanceM(a: Pair<Double, Double>, b: Pair<Double, Double>): Double {
            val r = 6_371_000.0
            val lat = (a.first + b.first) / 2 * PI / 180
            val dx = (b.second - a.second) * PI / 180 * cos(lat) * r
            val dy = (b.first - a.first) * PI / 180 * r
            return sqrt(dx * dx + dy * dy)
        }
    }
}
