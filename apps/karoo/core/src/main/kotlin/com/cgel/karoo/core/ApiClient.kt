package com.cgel.karoo.core

import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerializationException

sealed class ApiResult<out T> {
    data class Ok<T>(val value: T) : ApiResult<T>()

    /** 伺服器回了非 2xx。code 取自 `{"error":{"code":…}}`，解析不到時為 null。 */
    data class HttpError(val status: Int, val code: String?, val message: String) : ApiResult<Nothing>()

    /** 沒拿到回應，或回應的 JSON 對不上契約。 */
    data class NetworkError(val message: String) : ApiResult<Nothing>()
}

data class InitialUrlResult(
    val url: String,
    val replacedInsecure: Boolean,
    val replacedLoopback: Boolean = false,
)

/**
 * 主辦人給的網址可能少了 https:// 或多了結尾斜線。只接受 http / https；
 * http 只對 127.0.0.1 / localhost 允許明文，正式網址應該是 Tailscale Funnel 的 https。
 */
object ServerUrl {
    private val LOOPBACK_HOSTS = setOf("127.0.0.1", "localhost", "10.0.2.2")

    fun normalize(input: String): String? {
        var s = input.trim()
        if (s.isEmpty()) return null
        if (!s.contains("://")) s = "https://$s"
        val uri = try {
            java.net.URI(s)
        } catch (_: Exception) {
            return null
        }
        val scheme = uri.scheme?.lowercase() ?: return null
        if (scheme != "https" && scheme != "http") return null
        if (uri.host.isNullOrEmpty()) return null
        if (!uri.query.isNullOrEmpty() || !uri.fragment.isNullOrEmpty()) return null
        return s.trimEnd('/')
    }

    fun isInsecure(url: String): Boolean = url.startsWith("http://", ignoreCase = true)

    fun isLoopback(url: String): Boolean {
        val raw = url.trim()
        if (raw.isEmpty()) return false
        val withScheme = if (raw.contains("://")) raw else "https://$raw"
        val uri = try {
            java.net.URI(withScheme)
        } catch (_: Exception) {
            return false
        }
        val host = uri.host?.lowercase() ?: return false
        return host in LOOPBACK_HOSTS
    }

    /** 只有 https，或明文 127.0.0.1 / localhost 才符合 network_security_config。 */
    fun isAllowedUrl(url: String): Boolean {
        val uri = try {
            java.net.URI(url.trim())
        } catch (_: Exception) {
            return false
        }
        val scheme = uri.scheme?.lowercase() ?: return false
        val host = uri.host?.lowercase() ?: return false
        return when (scheme) {
            "https" -> true
            "http" -> host == "127.0.0.1" || host == "localhost"
            else -> false
        }
    }

    /**
     * 啟動時解析儲存的伺服器網址：
     * - 若存的網址是 loopback（127.0.0.1 / localhost / 10.0.2.2）且建置有預設網址，
     *   改回預設網址並標記 replacedLoopback = true（沒有預設網址的建置照舊）。
     * - 若存的網址是非 https 且非 127.0.0.1 / localhost，改用內建預設網址並標記 replacedInsecure = true。
     */
    fun resolveInitialUrl(savedUrl: String, defaultUrl: String): InitialUrlResult {
        val saved = savedUrl.trim()
        val fallback = normalize(defaultUrl) ?: defaultUrl.trim()
        if (saved.isEmpty()) return InitialUrlResult(fallback, replacedInsecure = false)
        val normalized = normalize(saved)
        if (normalized != null) {
            if (fallback.isNotEmpty() && isLoopback(normalized) && !isLoopback(fallback)) {
                return InitialUrlResult(fallback, replacedInsecure = false, replacedLoopback = true)
            }
            if (isAllowedUrl(normalized)) {
                return InitialUrlResult(normalized, replacedInsecure = false)
            }
        }
        return InitialUrlResult(fallback, replacedInsecure = true)
    }
}

class ApiClient(
    private val baseUrl: String,
    private val transport: HttpTransport,
) {
    suspend fun pair(pairingCode: String): ApiResult<PairDeviceResponse> =
        call(
            "POST",
            ApiPaths.PAIR_DEVICE,
            token = null,
            body = ContractJson.encodeToString(PairDeviceRequest.serializer(), PairDeviceRequest(pairingCode)),
            serializer = PairDeviceResponse.serializer(),
        )

    suspend fun uploadTelemetry(
        eventId: String,
        token: String,
        reports: List<TelemetryReport>,
    ): ApiResult<TelemetryAccepted> {
        require(reports.size in 1..ContractConstants.MAX_REPORTS_PER_BATCH) { "1..50 reports per batch" }
        return call(
            "POST",
            ApiPaths.telemetry(eventId),
            token,
            ContractJson.encodeToString(TelemetryBatch.serializer(), TelemetryBatch(reports)),
            TelemetryAccepted.serializer(),
        )
    }

    suspend fun snapshot(eventId: String, token: String): ApiResult<RoomSnapshot> =
        call("GET", ApiPaths.snapshot(eventId), token, null, RoomSnapshot.serializer())

    /** 車錶儀表板精簡狀態（排名、距第一名、風、最新聊天）。 */
    suspend fun dash(eventId: String, token: String, afterChatId: String? = null): ApiResult<RiderDashResponse> =
        call("GET", ApiPaths.riderDash(eventId, afterChatId), token, null, RiderDashResponse.serializer())

    /** 送出一則快速訊息。不重試，避免重複發話。 */
    suspend fun sendQuickChat(eventId: String, token: String, quickId: String): ApiResult<ChatMessage> =
        call(
            "POST",
            ApiPaths.eventChat(eventId),
            token,
            ContractJson.encodeToString(SendQuickChatRequest.serializer(), SendQuickChatRequest(quickId)),
            ChatMessage.serializer(),
        )

    /** 送出一則自訂文字訊息。不重試，避免重複發話。 */
    suspend fun sendCustomChat(eventId: String, token: String, text: String): ApiResult<ChatMessage> =
        call(
            "POST",
            ApiPaths.eventChat(eventId),
            token,
            ContractJson.encodeToString(SendCustomChatRequest.serializer(), SendCustomChatRequest(text)),
            ChatMessage.serializer(),
        )

    /**
     * 活動路線。活動沒有路線時回 Ok(null)。
     * 路線可能有上千點、超過 Karoo MakeHttpRequest 的 100 KB 上限，呼叫端應給可處理大回應的傳輸層。
     */
    suspend fun eventRoute(eventId: String, token: String, maxPoints: Int? = null): ApiResult<Route?> =
        when (val r = call("GET", ApiPaths.eventRoute(eventId, maxPoints), token, null, Route.serializer())) {
            is ApiResult.HttpError ->
                if (r.status == 404 && r.code == ErrorCodes.ROUTE_NOT_FOUND) ApiResult.Ok(null) else r
            else -> r
        }

    /** 活動的沿線地點。活動沒有路線時回 Ok(emptyList())。 */
    suspend fun eventPois(eventId: String, token: String): ApiResult<PoiFetch> =
        when (val r = call("GET", ApiPaths.eventPois(eventId), token, null, RoutePoisResponse.serializer())) {
            is ApiResult.HttpError ->
                if (r.status == 404 && r.code == ErrorCodes.ROUTE_NOT_FOUND) ApiResult.Ok(PoiFetch(emptyList(), true)) else r
            else -> r.mapOk { PoiFetch(it.pois, it.complete) }
        }

    private fun <T, R> ApiResult<T>.mapOk(f: (T) -> R): ApiResult<R> =
        when (this) {
            is ApiResult.Ok -> ApiResult.Ok(f(value))
            is ApiResult.HttpError -> this
            is ApiResult.NetworkError -> this
        }

    /**
     * 回傳伺服器確認後的 shareMetrics。伺服器回更新後的 Rider；
     * 萬一回應沒有本體，2xx 視為已套用請求的值。
     */
    suspend fun setShareMetrics(eventId: String, token: String, shareMetrics: Boolean): ApiResult<Boolean> {
        val body = ContractJson.encodeToString(ShareMetricsRequest.serializer(), ShareMetricsRequest(shareMetrics))
        return when (val r = raw("PATCH", ApiPaths.riderMe(eventId), token, body)) {
            is HttpResult.NetworkError -> ApiResult.NetworkError(r.message)
            is HttpResult.Response ->
                if (r.status in 200..299) {
                    val confirmed = runCatching {
                        ContractJson.decodeFromString(Rider.serializer(), r.text).shareMetrics
                    }.getOrNull()
                    ApiResult.Ok(confirmed ?: shareMetrics)
                } else {
                    httpError(r)
                }
        }
    }

    /**
     * 分開設定心率與功率是否公開。回傳伺服器確認後的 (心率, 功率)；
     * 萬一回應沒有本體，2xx 視為已套用請求的值。
     */
    suspend fun setPrivacy(
        eventId: String,
        token: String,
        shareHeartRate: Boolean,
        sharePower: Boolean,
    ): ApiResult<Pair<Boolean, Boolean>> {
        val body = ContractJson.encodeToString(PrivacyRequest.serializer(), PrivacyRequest(shareHeartRate, sharePower))
        return when (val r = raw("PATCH", ApiPaths.riderMe(eventId), token, body)) {
            is HttpResult.NetworkError -> ApiResult.NetworkError(r.message)
            is HttpResult.Response ->
                if (r.status in 200..299) {
                    val confirmed = runCatching {
                        val rider = ContractJson.decodeFromString(Rider.serializer(), r.text)
                        rider.heartRateShared to rider.powerShared
                    }.getOrNull()
                    ApiResult.Ok(confirmed ?: (shareHeartRate to sharePower))
                } else {
                    httpError(r)
                }
        }
    }

    private suspend fun raw(method: String, path: String, token: String?, body: String?): HttpResult {
        val headers = buildMap {
            put("Accept", "application/json")
            if (body != null) put("Content-Type", "application/json")
            if (token != null) put("Authorization", "Bearer $token")
        }
        return transport.execute(HttpRequest(method, baseUrl + path, headers, body?.toByteArray(Charsets.UTF_8)))
    }

    private suspend fun <T> call(
        method: String,
        path: String,
        token: String?,
        body: String?,
        serializer: KSerializer<T>,
    ): ApiResult<T> = when (val r = raw(method, path, token, body)) {
        is HttpResult.NetworkError -> ApiResult.NetworkError(r.message)
        is HttpResult.Response ->
            if (r.status in 200..299) {
                try {
                    ApiResult.Ok(ContractJson.decodeFromString(serializer, r.text))
                } catch (e: SerializationException) {
                    ApiResult.NetworkError("unexpected response: ${e.message}")
                } catch (e: IllegalArgumentException) {
                    ApiResult.NetworkError("unexpected response: ${e.message}")
                }
            } else {
                httpError(r)
            }
    }

    private fun httpError(r: HttpResult.Response): ApiResult.HttpError {
        val detail = runCatching { ContractJson.decodeFromString(ApiErrorBody.serializer(), r.text).error }.getOrNull()
        return ApiResult.HttpError(r.status, detail?.code, detail?.message ?: "HTTP ${r.status}")
    }
}
