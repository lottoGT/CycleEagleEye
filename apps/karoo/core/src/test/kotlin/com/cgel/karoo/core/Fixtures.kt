package com.cgel.karoo.core

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject

/** 可控制的時鐘 */
class FakeClock(var now: Long) {
    fun advance(ms: Long) {
        now += ms
    }
    val fn: () -> Long = { now }
}

/**
 * 傳輸層的假伺服器：依 "METHOD /path" 回應，記錄每個請求。
 * 預設行為模擬 server-core 的契約；個別測試用 [respond] 覆寫。
 */
class FakeServer(private val clock: FakeClock) : HttpTransport {
    data class Recorded(val method: String, val path: String, val headers: Map<String, String>, val body: String?, val query: String? = null)

    val requests = mutableListOf<Recorded>()
    var offline = false
    private val overrides = mutableMapOf<String, (Recorded) -> HttpResult>()

    var event = Fixtures.event(clock.now)
    var rider = Fixtures.rider()
    var secondaryPairing: Triple<String, RideEvent, Rider>? = null
    val acceptedReports = mutableListOf<TelemetryReport>()

    fun respond(route: String, handler: (Recorded) -> HttpResult) {
        overrides[route] = handler
    }

    fun clearOverride(route: String) {
        overrides.remove(route)
    }

    fun telemetryRequests() = requests.filter { it.path.endsWith("/telemetry") }

    override suspend fun execute(request: HttpRequest): HttpResult {
        val full = request.url.substringAfter("://").substringAfter('/').let { "/$it" }
        val path = full.substringBefore('?')
        val query = if ('?' in full) full.substringAfter('?') else null
        val rec = Recorded(request.method, path, request.headers, request.body?.toString(Charsets.UTF_8), query)
        requests += rec
        if (offline) return HttpResult.NetworkError("offline")
        overrides["${request.method} $path"]?.let { return it(rec) }
        return defaultRoute(rec)
    }

    private fun defaultRoute(r: Recorded): HttpResult {
        val authed = r.headers["Authorization"] == "Bearer ${Fixtures.TOKEN}"
        return when {
            r.method == "POST" && r.path == "/api/pair" -> {
                val code = Json.parseToJsonElement(r.body!!).jsonObject["pairingCode"].toString().trim('"')
                val sec = secondaryPairing
                when {
                    code == Fixtures.CODE -> ok(
                        ContractJson.encodeToString(
                            PairDeviceResponse.serializer(),
                            PairDeviceResponse(Fixtures.TOKEN, event.id, rider, event),
                        ),
                    )
                    sec != null && code == sec.first -> ok(
                        ContractJson.encodeToString(
                            PairDeviceResponse.serializer(),
                            PairDeviceResponse(Fixtures.TOKEN_2, sec.second.id, sec.third, sec.second),
                        ),
                    )
                    else -> err(404, ErrorCodes.PAIRING_NOT_FOUND)
                }
            }
            !authed && r.headers["Authorization"] != "Bearer ${Fixtures.TOKEN_2}" -> err(401, "unauthorized")
            r.method == "POST" && r.path == "/api/events/${event.id}/telemetry" -> {
                val now = clock.now
                when {
                    now >= event.endsAt -> err(409, ErrorCodes.RIDE_ENDED)
                    rider.finishedAt != null -> err(409, ErrorCodes.RIDER_FINISHED)
                    now < event.startsAt - ContractConstants.ACCEPT_BEFORE_START_MS -> err(409, ErrorCodes.RIDE_NOT_LIVE)
                    else -> {
                        val reports = Json.parseToJsonElement(r.body!!).jsonObject["reports"]!!.jsonArray
                        check(reports.size in 1..50)
                        reports.forEach {
                            acceptedReports += ContractJson.decodeFromJsonElement(TelemetryReport.serializer(), it)
                        }
                        ok("""{"accepted":${reports.size},"status":"live"}""")
                    }
                }
            }
            r.method == "GET" && r.path == "/api/events/${event.id}/snapshot" ->
                ok(ContractJson.encodeToString(RoomSnapshot.serializer(), Fixtures.snapshot(event, rider, clock.now)))
            r.method == "GET" && r.path == "/api/events/${event.id}/route" ->
                if (event.routeId == null) err(404, ErrorCodes.ROUTE_NOT_FOUND)
                else ok(Fixtures.routeJson(event.routeId!!))
            r.method == "GET" && r.path == "/api/events/${event.id}/pois" ->
                if (event.routeId == null) err(404, ErrorCodes.ROUTE_NOT_FOUND)
                else ok(Fixtures.routePoisJson())
            r.method == "PATCH" && r.path == "/api/events/${event.id}/riders/me" -> {
                val body = Json.parseToJsonElement(r.body!!) as JsonObject
                fun flag(key: String) = body[key]?.toString()?.toBooleanStrictOrNull()
                val legacy = flag("shareMetrics")
                val hr = flag("shareHeartRate") ?: legacy ?: rider.heartRateShared
                val power = flag("sharePower") ?: legacy ?: rider.powerShared
                rider = rider.copy(shareHeartRate = hr, sharePower = power, shareMetrics = hr && power)
                ok(ContractJson.encodeToString(Rider.serializer(), rider))
            }
            else -> err(404, "not_found")
        }
    }

    companion object {
        fun ok(body: String) = HttpResult.Response(200, body.toByteArray())
        fun err(status: Int, code: String) =
            HttpResult.Response(status, """{"error":{"code":"$code","message":"$code"}}""".toByteArray())
    }
}

object Fixtures {
    /** 依 schemas.ts 的 Route 格式，含地圖用不到的欄位 */
    fun routeJson(id: String, n: Int = 3): String {
        val pts = (0 until n).joinToString(",") { i ->
            """{"lat":${25.0 + i * 0.0001},"lng":121.5,"eleM":null,"distM":${i * 11.1},"gradePct":0}"""
        }
        return """{"id":"$id","name":"北海岸","source":"planned","profile":"fastbike",
            "waypoints":[{"lat":25.0,"lng":121.5}],"points":[$pts],"distanceM":${(n - 1) * 11.1},
            "ascentM":0,"descentM":0,"createdAt":1,"updatedAt":2}"""
    }

    /** 依 schemas.ts 的 Poi 格式，含 car 端不解析的 origin / note（驗證 ignoreUnknownKeys） */
    fun poiJson(id: String, category: String, name: String, routeDistM: Double, brand: String? = null): String {
        val brandPart = if (brand == null) "" else ",\"brand\":\"$brand\""
        return """{"id":"$id"$brandPart,"category":"$category","name":"$name","lat":25.0,"lng":121.5,"routeDistM":$routeDistM,"offRouteM":12.5,"origin":"osm","note":null}"""
    }

    /** 依 schemas.ts 的 RoutePoisResponse 格式（pois 依 routeDistM 排序、含 sources） */
    fun routePoisJson(n: Int = 3, overpassState: String = "ok"): String {
        val pois = (0 until n).joinToString(",") { i ->
            poiJson(
                id = "osm-n${100 + i}",
                category = if (i % 2 == 0) "convenience" else "fuel",
                name = "7-ELEVEN 第 ${100 + i} 號",
                routeDistM = i * 500.0,
                brand = if (i % 2 == 0) "7-ELEVEN" else null,
            )
        }
        val error = if (overpassState == "ok") "null" else "\"Overpass 回應太慢\""
        return """{"pois":[$pois],"sources":[{"source":"overpass","state":"$overpassState","fetchedAt":null,"error":$error},""" +
            """{"source":"favorites","state":"ok","fetchedAt":1763190000000,"error":null}]}"""
    }

    const val TOKEN = "rt_secret"
    const val TOKEN_2 = "rt_secret_2"
    const val CODE = "123456"
    const val CODE_2 = "654321"
    const val URL = "https://ride.example.ts.net"
    const val MINUTE = 60_000L
    const val HOUR = 60 * MINUTE

    /** 活動在 now 開始、4 小時後結束 */
    fun event(now: Long, startsAt: Long = now, endsAt: Long = now + 4 * HOUR) = RideEvent(
        id = "ev1",
        title = "北海岸約騎",
        description = "",
        rules = listOf("戴安全帽"),
        meetingPoint = "淡水捷運站",
        startsAt = startsAt,
        endsAt = endsAt,
        routeId = "r1",
        status = EventStatus.LIVE,
        createdAt = now - HOUR,
    )

    fun rider(id: String = "rd1", color: String = "#38bdf8", share: Boolean = true) = Rider(
        id = id,
        eventId = "ev1",
        name = "阿明",
        avatarId = "wolf_68",
        color = color,
        weightKg = 68.0,
        ftpW = 255.0,
        shareMetrics = share,
        joinedAt = 0,
    )

    fun state(riderId: String, lat: Double, lng: Double, online: Boolean = true, now: Long = 0) = RiderState(
        riderId = riderId,
        lat = lat,
        lng = lng,
        eleM = null,
        headingDeg = 90.0,
        speedKph = 28.0,
        routeDistM = 1200.0,
        hrBpm = null,
        powerW = 210.0,
        powerEstimated = true,
        wPerKg = 3.1,
        rank = 1,
        gapToLeaderM = 0.0,
        gapToLeaderS = 0.0,
        groupId = "g1",
        source = TelemetrySource.KAROO,
        lastSeenAt = now,
        online = online,
    )

    fun snapshot(event: RideEvent, me: Rider, now: Long, status: EventStatus = event.status) = RoomSnapshot(
        eventId = event.id,
        status = status,
        serverTime = now,
        endsAt = event.endsAt,
        riders = listOf(me, rider("rd2", "#f59e0b", share = false).copy(name = "小華")),
        states = listOf(
            state(me.id, 25.17, 121.44, now = now),
            state("rd2", 25.18, 121.45, online = false, now = now),
        ),
        groups = listOf(RiderGroup("g1", "主集團", listOf(me.id, "rd2"), 1200.0, 0.0)),
    )
}
