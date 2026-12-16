package com.cgel.karoo.core

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/**
 * 每個活動只載入一次沿線地點（補給點、加油站、警察局、火車站…），成功後快取不再重抓。
 * 失敗（斷線、5xx）或伺服器回報資料不完整（來源 partial／error）不快取，下次 [ensureLoaded] 再試；
 * 活動沒有路線則快取為空清單，不再問。
 *
 * 與 [RouteLoader] 相同，先用 [apiFor]（車錶上是 Karoo 的 MakeHttpRequest，可經手機藍牙），
 * 拿不到（斷線）時再用 [fallbackApiFor]（直接走 Wi-Fi）。
 */
class PoiLoader(
    private val session: RideSessionController,
    private val apiFor: (serverUrl: String) -> ApiClient,
    private val fallbackApiFor: ((serverUrl: String) -> ApiClient)? = null,
    private val log: (String) -> Unit = {},
) {
    private val mutex = Mutex()
    private var loadedEventId: String? = null
    private val _pois = MutableStateFlow<List<Poi>?>(null)

    /** null = 尚未載入（或載入失敗） */
    val pois: StateFlow<List<Poi>?> = _pois.asStateFlow()

    /** 回傳是否真的發出請求 */
    suspend fun ensureLoaded(): Boolean = mutex.withLock {
        val state = session.state.value
        if (state !is SessionState.Waiting && state !is SessionState.Uploading) {
            loadedEventId = null
            _pois.value = null
            return@withLock false
        }
        val p = state.pairing
        if (loadedEventId == p.eventId) return@withLock false
        if (p.event.routeId == null) {
            loadedEventId = p.eventId
            _pois.value = emptyList()
            return@withLock false
        }
        var r = apiFor(p.serverUrl).eventPois(p.eventId, p.riderToken)
        if (r is ApiResult.NetworkError && fallbackApiFor != null) {
            log("pois via primary failed (${r.message}), trying fallback")
            r = fallbackApiFor.invoke(p.serverUrl).eventPois(p.eventId, p.riderToken)
        }
        when (r) {
            is ApiResult.Ok -> {
                log("pois loaded: ${r.value.pois.size} (complete=${r.value.complete})")
                // 先畫拿到的；不完整（伺服器的 Overpass 還在查）就不標成已載入，下次再抓
                if (r.value.complete) loadedEventId = p.eventId
                _pois.value = r.value.pois
            }
            is ApiResult.HttpError -> {
                if (r.status == 401 || r.status == 403) session.onAuthRejected(r.message)
                if (r.code == ErrorCodes.RIDE_ENDED) session.end(EndReason.SERVER)
            }
            is ApiResult.NetworkError -> Unit
        }
        true
    }

    fun clear() {
        loadedEventId = null
        _pois.value = null
    }
}
