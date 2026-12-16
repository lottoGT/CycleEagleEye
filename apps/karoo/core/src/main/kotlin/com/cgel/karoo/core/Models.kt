package com.cgel.karoo.core

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/*
 * 手動對齊 packages/shared/src/schemas.ts 的資料契約。
 * 那份檔案改了，這裡要跟著改；ContractJsonTest 以契約範例 JSON 驗證兩邊一致。
 *
 * 單位寫在欄位名稱裡（M = 公尺、Mps = 公尺/秒、Kph = 公里/小時、W = 瓦、Bpm = 每分鐘心跳），
 * 時間一律是 epoch 毫秒。
 */

/** 解析伺服器回應：忽略不認得的欄位（伺服器之後加欄位不會讓車錶壞掉）；送出時 null 欄位直接省略。 */
val ContractJson: Json = Json {
    ignoreUnknownKeys = true
    explicitNulls = false
    encodeDefaults = true
    coerceInputValues = false
}

@Serializable
enum class EventStatus {
    @SerialName("scheduled") SCHEDULED,
    @SerialName("live") LIVE,
    @SerialName("ended") ENDED,
}

@Serializable
enum class TelemetrySource {
    @SerialName("phone") PHONE,
    @SerialName("karoo") KAROO,
    @SerialName("garmin") GARMIN,
    @SerialName("simulator") SIMULATOR,
}

@Serializable
data class RideEvent(
    val id: String,
    val title: String,
    val description: String = "",
    val rules: List<String> = emptyList(),
    val meetingPoint: String = "",
    val startsAt: Long,
    val endsAt: Long,
    val routeId: String? = null,
    val status: EventStatus,
    val createdAt: Long = 0,
)

@Serializable
data class Rider(
    val id: String,
    val eventId: String,
    val name: String,
    val avatarId: String,
    /** "#rrggbb"，伺服器依加入順序分配，地圖光點用這個顏色 */
    val color: String,
    val weightKg: Double,
    val ftpW: Double,
    val shareMetrics: Boolean,
    /** 伺服器 2026-11-22 起分開的兩個開關；舊伺服器或舊的配對存檔沒有這兩欄時是 null */
    val shareHeartRate: Boolean? = null,
    val sharePower: Boolean? = null,
    val joinedAt: Long,
    /** 車手按「完成約騎」的時間；還在騎為 null 或不帶 */
    val finishedAt: Long? = null,
) {
    /** 心率是否公開；沒有新欄位時退回 shareMetrics */
    val heartRateShared: Boolean get() = shareHeartRate ?: shareMetrics
    /** 功率（含估算與 W/kg）是否公開；沒有新欄位時退回 shareMetrics */
    val powerShared: Boolean get() = sharePower ?: shareMetrics
}

/**
 * 車錶 → 伺服器。沒有的欄位保持 null，序列化時省略（契約是 optional，不是 nullable），
 * 絕不能用 0 頂替沒有感測器的數值。
 */
@Serializable
data class TelemetryReport(
    val ts: Long,
    val lat: Double,
    val lng: Double,
    val eleM: Double? = null,
    val speedMps: Double? = null,
    val headingDeg: Double? = null,
    val accuracyM: Double? = null,
    val hrBpm: Int? = null,
    val powerW: Int? = null,
    val cadenceRpm: Int? = null,
    val source: TelemetrySource = TelemetrySource.KAROO,
)

@Serializable
data class RiderState(
    val riderId: String,
    val lat: Double,
    val lng: Double,
    val eleM: Double? = null,
    val headingDeg: Double? = null,
    /** 速度未知時為 null，不可當成 0 */
    val speedKph: Double? = null,
    val routeDistM: Double? = null,
    /** 累計已騎距離（自由騎模式的名次依據）；伺服器沒有資料時為 null */
    val riddenM: Double? = null,
    val hrBpm: Double? = null,
    val powerW: Double? = null,
    val powerEstimated: Boolean,
    val wPerKg: Double? = null,
    val rank: Int? = null,
    val gapToLeaderM: Double? = null,
    val gapToLeaderS: Double? = null,
    val groupId: String? = null,
    val source: TelemetrySource,
    val lastSeenAt: Long,
    val online: Boolean,
)

@Serializable
data class RiderGroup(
    val id: String,
    val label: String,
    val riderIds: List<String>,
    val leadRouteDistM: Double,
    val gapToAheadM: Double,
)

/** 原生地圖只讀取補給車的識別碼、分享狀態和定位。 */
@Serializable
data class SupportVehicle(
    val id: String,
    val sharing: Boolean,
    val lat: Double? = null,
    val lng: Double? = null,
    val ts: Long? = null,
)

@Serializable
data class RoomSnapshot(
    val eventId: String,
    val status: EventStatus,
    val serverTime: Long,
    val endsAt: Long,
    val riders: List<Rider>,
    val states: List<RiderState>,
    val groups: List<RiderGroup>,
    /** "route"：名次與集團依路線里程；"free"：依已騎距離與彼此實際距離。舊伺服器沒有這個欄位時當成 "route" */
    val rankingMode: String = "route",
    val supportVehicles: List<SupportVehicle> = emptyList(),
)

@Serializable
data class RoutePoint(
    val lat: Double,
    val lng: Double,
    val eleM: Double? = null,
    val distM: Double,
    val gradePct: Double = 0.0,
)

/** 只解析地圖需要的欄位；其餘（waypoints、source…）忽略 */
@Serializable
data class Route(
    val id: String,
    val name: String,
    val points: List<RoutePoint>,
    val distanceM: Double,
)

/** 沿線地點（補給點、加油站、警察局、火車站…）。欄位與 `@cgel/shared` 的 `Poi` 一致 */
@Serializable
data class Poi(
    val id: String,
    /** convenience / fuel / water / toilet / bike_shop / police / train_station / favorite */
    val category: String,
    val name: String,
    /** 例如 7-ELEVEN、全家、中油 */
    val brand: String? = null,
    val lat: Double,
    val lng: Double,
    val routeDistM: Double,
    val offRouteM: Double,
)

/** API.eventPois 的回應（`@cgel/shared` 的 `RoutePoisResponse`） */
@Serializable
data class RoutePoisResponse(val pois: List<Poi>, val sources: List<PoiSourceStatus> = emptyList()) {
    /** 每個來源都是 ok 或 disabled 才算完整；partial／error（例如 Overpass 還在查）要稍後再抓 */
    val complete: Boolean get() = sources.all { it.state == "ok" || it.state == "disabled" }
}

@Serializable
data class PoiSourceStatus(val source: String, val state: String)

/** [ApiClient.eventPois] 的結果：complete = false 時清單可能不完整，呼叫端應稍後重抓 */
data class PoiFetch(val pois: List<Poi>, val complete: Boolean)

// ───────── 車錶儀表板與聊天（對應 schemas.ts 的 RiderDashResponse / ChatMessage） ─────────

/** API.riderDash 的 gap 欄位：自己不是第一時 to = "leader"，自己是第一時 to = "second"。 */
@Serializable
data class DashGap(
    val to: String,
    val meters: Double,
    val name: String,
)

/** API.riderDash 的 wind 欄位：值缺的欄位為 null，不可補 0。 */
@Serializable
data class DashWind(
    val speedMps: Double? = null,
    val gustMps: Double? = null,
    /** 風的來向，0 = 北風 */
    val fromDeg: Double? = null,
    val time: Long,
    /** "forecast" 或 "observation" */
    val kind: String,
)

/**
 * API.riderDash 的聊天項目。
 * quickId 與 kind 用字串保存：伺服器之後新增快速訊息種類時，解析不會失敗。
 */
@Serializable
data class DashChatMessage(
    val id: String,
    val sentAt: Long,
    /** "rider" / "spectator" / "host" */
    val kind: String,
    val nickname: String,
    val text: String,
    val quickId: String? = null,
)

/** API.riderDash 的回應。 */
@Serializable
data class RiderDashResponse(
    val serverTime: Long,
    val status: EventStatus,
    val startsAt: Long,
    val endsAt: Long,
    val finished: Boolean = false,
    val ftpW: Double,
    val rankingMode: String = "route",
    val rank: Int? = null,
    val rankedCount: Int = 0,
    val gap: DashGap? = null,
    val wind: DashWind? = null,
    val chat: List<DashChatMessage> = emptyList(),
)

/** POST API.eventChat 的快速訊息請求本體（SendChatRequest）。 */
@Serializable
data class SendQuickChatRequest(val quickId: String)

/** POST API.eventChat 的自訂文字請求本體（SendChatRequest）。 */
@Serializable
data class SendCustomChatRequest(val text: String)

/** POST API.eventChat 回傳的 201 ChatMessage。 */
@Serializable
data class ChatMessage(
    val id: String,
    val eventId: String,
    val sentAt: Long,
    val kind: String,
    val riderId: String? = null,
    val clientId: String? = null,
    val nickname: String,
    val text: String,
    val quickId: String? = null,
)

/** 對應 packages/shared/src/api.ts 的 QUICK_CHAT_TEXT。 */
object QuickChat {
    const val OK = "ok"
    const val WAIT = "wait"
    const val BONK = "bonk"
    const val MECHANICAL = "mechanical"
    const val CHEER = "cheer"
    const val TURN_WAIT = "turn_wait"
    const val LEFT = "left"
    const val RIGHT = "right"
    const val LOOK = "look"
    const val PULL = "pull"

    val TEXT: Map<String, String> = mapOf(
        OK to "收到",
        WAIT to "等我一下",
        BONK to "我爆了",
        MECHANICAL to "機械故障了",
        CHEER to "加油！",
        TURN_WAIT to "待轉",
        LEFT to "左轉",
        RIGHT to "右轉",
        LOOK to "注意路邊有妹子",
        PULL to "沒力了換人破風",
    )

    const val CUSTOM_MAX_CHARS = 30
    const val CUSTOM_SLOT_COUNT = 3
    private const val CUSTOM_ACTION_PREFIX = "quick-custom-"

    /** BonusAction 的 actionId（如 "quick-left"）→ quickId（"left"）；不是預設快速發話回 null。 */
    fun fromBonusActionId(actionId: String): String? {
        if (!actionId.startsWith("quick-")) return null
        val id = actionId.removePrefix("quick-")
        return id.takeIf { it in TEXT }
    }

    /** BonusAction 的 actionId（如 "quick-custom-1"）→ 自訂槽位（1..3）；不是自訂快速話回 null。 */
    fun customSlotFromBonusActionId(actionId: String): Int? {
        if (!actionId.startsWith(CUSTOM_ACTION_PREFIX)) return null
        val slot = actionId.removePrefix(CUSTOM_ACTION_PREFIX).toIntOrNull() ?: return null
        return slot.takeIf { it in 1..CUSTOM_SLOT_COUNT }
    }

    /** 整理自訂快速話文字：去掉前後空白並限制最多 [CUSTOM_MAX_CHARS] 字；空或全空白回 null。 */
    fun normalizeCustomText(raw: String?): String? {
        if (raw == null) return null
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) return null
        if (trimmed.length <= CUSTOM_MAX_CHARS) return trimmed
        var cut = CUSTOM_MAX_CHARS
        if (Character.isHighSurrogate(trimmed[cut - 1])) {
            cut--
        }
        return trimmed.substring(0, cut).trimEnd().takeIf { it.isNotEmpty() }
    }

    fun textOf(quickId: String): String = TEXT[quickId] ?: quickId
}

// ───────── 請求 / 回應本體（對應 schemas.ts 的 server-core 區段） ─────────

@Serializable
data class PairDeviceRequest(val pairingCode: String)

@Serializable
data class PairDeviceResponse(
    val riderToken: String,
    val eventId: String,
    val rider: Rider,
    val event: RideEvent,
)

@Serializable
data class TelemetryBatch(val reports: List<TelemetryReport>)

/**
 * accepted 是伺服器實際採用的筆數；時間早於上一筆或在未來的會被略過，
 * 所以 accepted 小於送出筆數是正常的，不代表要重送。
 */
@Serializable
data class TelemetryAccepted(val accepted: Int, val status: EventStatus)

@Serializable
data class ShareMetricsRequest(val shareMetrics: Boolean)

@Serializable
data class PrivacyRequest(val shareHeartRate: Boolean, val sharePower: Boolean)

@Serializable
data class ApiErrorBody(val error: ApiErrorDetail)

@Serializable
data class ApiErrorDetail(val code: String, val message: String = "")

/** 伺服器會用到的錯誤碼。 */
object ErrorCodes {
    const val PAIRING_NOT_FOUND = "pairing_not_found"
    const val RIDE_NOT_LIVE = "ride_not_live"
    const val RIDE_ENDED = "ride_ended"
    const val RIDER_FINISHED = "rider_finished"
    const val ROUTE_NOT_FOUND = "route_not_found"
    const val CHAT_CLOSED = "chat_closed"
    const val CHAT_TOO_FAST = "chat_too_fast"
    const val CHAT_MUTED = "chat_muted"
}

/** 對應 packages/shared/src/api.ts 的路徑。 */
object ApiPaths {
    const val PAIR_DEVICE = "/api/pair"
    fun telemetry(eventId: String) = "/api/events/${seg(eventId)}/telemetry"
    fun snapshot(eventId: String) = "/api/events/${seg(eventId)}/snapshot"
    fun riderDash(eventId: String, afterChatId: String? = null): String {
        val base = "/api/events/${seg(eventId)}/dash"
        return if (afterChatId.isNullOrEmpty()) base else "$base?afterChatId=${seg(afterChatId)}"
    }
    fun eventChat(eventId: String) = "/api/events/${seg(eventId)}/chat"
    /** maxPoints 有值時要求伺服器抽稀（2–100000），避開 Karoo MakeHttpRequest 約 100 KB 的回應上限 */
    fun eventRoute(eventId: String, maxPoints: Int? = null): String {
        val base = "/api/events/${seg(eventId)}/route"
        return if (maxPoints == null) base else "$base?maxPoints=$maxPoints"
    }
    fun eventPois(eventId: String) = "/api/events/${seg(eventId)}/pois"
    fun riderMe(eventId: String) = "/api/events/${seg(eventId)}/riders/me"

    private fun seg(s: String): String = java.net.URLEncoder.encode(s, "UTF-8").replace("+", "%20")
}

/** api.ts 的共用常數。 */
object ContractConstants {
    const val RIDER_OFFLINE_AFTER_MS = 30_000L
    /** MAX_TELEMETRY_BATCH */
    const val MAX_REPORTS_PER_BATCH = 50
    /** TELEMETRY_OPENS_BEFORE_START_MS：伺服器在活動開始前 30 分鐘開始收遙測 */
    const val ACCEPT_BEFORE_START_MS = 30 * 60_000L
    /** DASH_POLL_MS：車錶儀表板輪詢間隔 */
    const val DASH_POLL_MS = 15_000L
    /** DASH_CHAT_LIMIT：儀表板最多保留幾則聊天 */
    const val DASH_CHAT_LIMIT = 5
    /** DASH_CHAT_TEXT_MAX：儀表板單則聊天文字上限 */
    const val DASH_CHAT_TEXT_MAX = 60
}
