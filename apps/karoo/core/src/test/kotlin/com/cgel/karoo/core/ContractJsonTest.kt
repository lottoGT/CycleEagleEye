package com.cgel.karoo.core

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** 以照 schemas.ts 手寫的 JSON 驗證 Kotlin 模型與契約一致。 */
class ContractJsonTest {
    private val pairJson = """
        {
          "riderToken": "rt_abc",
          "eventId": "ev1",
          "rider": {
            "id": "rd1", "eventId": "ev1", "name": "阿明", "avatarId": "wolf_68",
            "color": "#38bdf8", "weightKg": 68, "ftpW": 255, "shareMetrics": true,
            "joinedAt": 1763190000000
          },
          "event": {
            "id": "ev1", "title": "北海岸約騎", "description": "慢騎", "rules": ["戴安全帽"],
            "meetingPoint": "淡水", "startsAt": 1763190000000, "endsAt": 1763204400000,
            "routeId": null, "status": "scheduled", "createdAt": 1763100000000,
            "someFutureField": {"x": 1}
          }
        }
    """.trimIndent()

    private val snapshotJson = """
        {
          "eventId": "ev1", "status": "live", "serverTime": 1763191000000, "endsAt": 1763204400000,
          "riders": [{
            "id": "rd1", "eventId": "ev1", "name": "阿明", "avatarId": "wolf_68",
            "color": "#38bdf8", "weightKg": 68.5, "ftpW": 255, "shareMetrics": false, "joinedAt": 1
          }],
          "states": [{
            "riderId": "rd1", "lat": 25.1, "lng": 121.4, "eleM": null, "headingDeg": null,
            "speedKph": null, "routeDistM": null, "hrBpm": null, "powerW": 180,
            "powerEstimated": true, "wPerKg": 2.6, "rank": null, "gapToLeaderM": null,
            "gapToLeaderS": null, "groupId": null, "source": "phone",
            "lastSeenAt": 1763190990000, "online": true
          }],
          "groups": [{"id": "g1", "label": "主集團", "riderIds": ["rd1"], "leadRouteDistM": 0, "gapToAheadM": 0}]
        }
    """.trimIndent()

    /** 自由騎模式：多 rankingMode 與 state 的 riddenM（其餘與 snapshotJson 相同） */
    private val freeSnapshotJson = """
        {
          "eventId": "ev1", "status": "live", "serverTime": 1763191000000, "endsAt": 1763204400000,
          "rankingMode": "free",
          "riders": [{
            "id": "rd1", "eventId": "ev1", "name": "阿明", "avatarId": "wolf_68",
            "color": "#38bdf8", "weightKg": 68.5, "ftpW": 255, "shareMetrics": false, "joinedAt": 1
          }],
          "states": [{
            "riderId": "rd1", "lat": 25.1, "lng": 121.4, "eleM": null, "headingDeg": null,
            "speedKph": null, "routeDistM": null, "riddenM": 12345.6, "hrBpm": null, "powerW": 180,
            "powerEstimated": true, "wPerKg": 2.6, "rank": null, "gapToLeaderM": null,
            "gapToLeaderS": null, "groupId": null, "source": "phone",
            "lastSeenAt": 1763190990000, "online": true
          }],
          "groups": [{"id": "g1", "label": "主集團", "riderIds": ["rd1"], "leadRouteDistM": 0, "gapToAheadM": 0}]
        }
    """.trimIndent()

    @Test
    fun decodesPairResponseAndIgnoresUnknownFields() {
        val r = ContractJson.decodeFromString(PairDeviceResponse.serializer(), pairJson)
        assertEquals("rt_abc", r.riderToken)
        assertEquals("#38bdf8", r.rider.color)
        assertEquals(68.0, r.rider.weightKg)
        assertEquals(EventStatus.SCHEDULED, r.event.status)
        assertNull(r.event.routeId)
        assertEquals(1763204400000, r.event.endsAt)
    }

    @Test
    fun decodesSnapshotWithNullables() {
        val s = ContractJson.decodeFromString(RoomSnapshot.serializer(), snapshotJson)
        assertEquals(EventStatus.LIVE, s.status)
        val st = s.states.single()
        assertNull(st.hrBpm)
        assertNull(st.rank)
        assertNull(st.speedKph, "速度未知是 null，不是 0")
        assertEquals(180.0, st.powerW)
        assertTrue(st.powerEstimated)
        assertEquals(TelemetrySource.PHONE, st.source)
        assertFalse(s.riders.single().shareMetrics)
    }

    @Test
    fun decodesFreeSnapshotWithRankingModeAndRiddenM() {
        val s = ContractJson.decodeFromString(RoomSnapshot.serializer(), freeSnapshotJson)
        assertEquals("free", s.rankingMode)
        assertEquals(12345.6, s.states[0].riddenM)
    }

    @Test
    fun oldSnapshotWithoutNewFieldsDecodesWithDefaults() {
        // 舊伺服器沒有 rankingMode 與 riddenM：解析不能失敗，退回預設值
        val s = ContractJson.decodeFromString(RoomSnapshot.serializer(), snapshotJson)
        assertEquals("route", s.rankingMode)
        assertNull(s.states[0].riddenM)
    }

    @Test
    fun telemetryOmitsMissingSensorsInsteadOfSendingZeroOrNull() {
        val report = TelemetryReport(ts = 1000, lat = 25.0, lng = 121.5, speedMps = 8.5, headingDeg = 270.0)
        val json = ContractJson.encodeToString(TelemetryBatch.serializer(), TelemetryBatch(listOf(report)))
        val obj = Json.parseToJsonElement(json).jsonObject["reports"]!!.let {
            (it as kotlinx.serialization.json.JsonArray)[0].jsonObject
        }
        assertEquals(setOf("ts", "lat", "lng", "speedMps", "headingDeg", "source"), obj.keys)
        assertEquals("\"karoo\"", obj["source"].toString())
        assertFalse(json.contains("null"))
    }

    @Test
    fun telemetryIntegersAreEncodedAsIntegers() {
        val report = TelemetryReport(ts = 1, lat = 0.0, lng = 0.0, hrBpm = 150, powerW = 240, cadenceRpm = 88)
        val json = ContractJson.encodeToString(TelemetryReport.serializer(), report)
        assertTrue(json.contains("\"hrBpm\":150"))
        assertTrue(json.contains("\"powerW\":240"))
        assertTrue(json.contains("\"cadenceRpm\":88"))
    }

    @Test
    fun decodesRiderFinishedAtOptionalAndNullable() {
        val base = """{"id":"rd1","eventId":"ev1","name":"阿明","avatarId":"letter","color":"#38bdf8","weightKg":68,"ftpW":255,"shareMetrics":true,"joinedAt":1}"""
        val omitted = ContractJson.decodeFromString(Rider.serializer(), base)
        assertNull(omitted.finishedAt)
        val nulled = ContractJson.decodeFromString(Rider.serializer(), base.dropLast(1) + ""","finishedAt":null}""")
        assertNull(nulled.finishedAt)
        val set = ContractJson.decodeFromString(Rider.serializer(), base.dropLast(1) + ""","finishedAt":1763192000000}""")
        assertEquals(1763192000000L, set.finishedAt)
    }

    @Test
    fun decodesErrorBody() {
        val e = ContractJson.decodeFromString(
            ApiErrorBody.serializer(),
            """{"error":{"code":"ride_not_live","message":"還沒開始","details":{"startsAt":1}}}""",
        )
        assertEquals(ErrorCodes.RIDE_NOT_LIVE, e.error.code)
        val finishedErr = ContractJson.decodeFromString(
            ApiErrorBody.serializer(),
            """{"error":{"code":"rider_finished","message":"你已完成約騎"}}""",
        )
        assertEquals(ErrorCodes.RIDER_FINISHED, finishedErr.error.code)
    }

    private val routePoisJson = """
        {
          "pois": [
            {"id":"osm-n123","category":"fuel","name":"中油","lat":25.1,"lng":121.5,"routeDistM":1000,"offRouteM":40},
            {"id":"osm-n456","category":"atm","name":"ATM","brand":null,"lat":25.2,"lng":121.6,"routeDistM":2000,"offRouteM":10,"origin":"favorite","note":"補充水"}
          ],
          "sources": [
            {"source":"overpass","state":"partial","fetchedAt":null,"error":"部分路段逾時"},
            {"source":"favorites","state":"ok","fetchedAt":1,"error":null}
          ]
        }
    """.trimIndent()

    @Test
    fun decodesRoutePoisAndIgnoresSourcesAndUnknownFields() {
        val r = ContractJson.decodeFromString(RoutePoisResponse.serializer(), routePoisJson)
        assertEquals(2, r.pois.size)
        assertEquals(false, r.complete, "overpass 是 partial，要稍後重抓")
        assertEquals("osm-n123", r.pois[0].id)
        assertEquals("fuel", r.pois[0].category)
        assertNull(r.pois[0].brand)
        // 未知分類原樣保留（地圖端決定用通用圖示）；origin / note 不在模型裡，直接忽略
        assertEquals("atm", r.pois[1].category)
        assertEquals(2000.0, r.pois[1].routeDistM)
    }

    @Test
    fun pathsMatchApiTs() {
        assertEquals("/api/pair", ApiPaths.PAIR_DEVICE)
        assertEquals("/api/events/ev1/telemetry", ApiPaths.telemetry("ev1"))
        assertEquals("/api/events/ev1/snapshot", ApiPaths.snapshot("ev1"))
        assertEquals("/api/events/ev1/riders/me", ApiPaths.riderMe("ev1"))
        assertEquals("/api/events/ev1/route", ApiPaths.eventRoute("ev1"))
        assertEquals("/api/events/ev1/route?maxPoints=1000", ApiPaths.eventRoute("ev1", 1000))
        assertEquals("/api/events/ev1/pois", ApiPaths.eventPois("ev1"))
        assertEquals("/api/events/a%2Fb/snapshot", ApiPaths.snapshot("a/b"))
    }

    @Test
    fun normalizesServerUrl() {
        assertEquals("https://demo-mac.example.ts.net", ServerUrl.normalize(" demo-mac.example.ts.net/ "))
        assertEquals("https://demo-mac.example.ts.net", ServerUrl.normalize("https://demo-mac.example.ts.net"))
        assertEquals("http://192.168.1.5:3300", ServerUrl.normalize("http://192.168.1.5:3300"))
        assertNull(ServerUrl.normalize("ftp://x"))
        assertNull(ServerUrl.normalize(""))
        assertNull(ServerUrl.normalize("https://x.net/?a=1"))
    }

    @Test
    fun evaluatesAllowedAndStartupServerUrls() {
        val def = "https://demo-mac.example.ts.net"
        assertTrue(ServerUrl.isAllowedUrl("https://demo-mac.example.ts.net"))
        assertTrue(ServerUrl.isAllowedUrl("http://127.0.0.1:3820"))
        assertTrue(ServerUrl.isAllowedUrl("http://localhost:3340"))
        assertFalse(ServerUrl.isAllowedUrl("http://192.168.1.5:3300"))
        assertFalse(ServerUrl.isAllowedUrl("http://mac-mini.local:3300"))
        assertFalse(ServerUrl.isAllowedUrl("ftp://example.com"))

        assertTrue(ServerUrl.isLoopback("http://127.0.0.1:3390"))
        assertTrue(ServerUrl.isLoopback("http://localhost:3340"))
        assertTrue(ServerUrl.isLoopback("http://10.0.2.2:3340"))
        assertFalse(ServerUrl.isLoopback(def))
        assertFalse(ServerUrl.isLoopback("http://192.168.1.5:3300"))

        assertEquals(InitialUrlResult(def, replacedInsecure = false), ServerUrl.resolveInitialUrl("", def))
        // 正常 https：保留原網址
        assertEquals(
            InitialUrlResult("https://other.ts.net", replacedInsecure = false),
            ServerUrl.resolveInitialUrl("https://other.ts.net/", def),
        )
        assertEquals(
            InitialUrlResult("https://other.ts.net", replacedInsecure = false),
            ServerUrl.resolveInitialUrl("https://other.ts.net/", ""),
        )
        // loopback + 有預設網址：改回預設網址
        assertEquals(
            InitialUrlResult(def, replacedInsecure = false, replacedLoopback = true),
            ServerUrl.resolveInitialUrl("http://127.0.0.1:3390", def),
        )
        assertEquals(
            InitialUrlResult(def, replacedInsecure = false, replacedLoopback = true),
            ServerUrl.resolveInitialUrl("http://localhost:3340", def),
        )
        assertEquals(
            InitialUrlResult(def, replacedInsecure = false, replacedLoopback = true),
            ServerUrl.resolveInitialUrl("http://10.0.2.2:3340", def),
        )
        // loopback + 沒有預設網址：開發者建置照舊保留
        assertEquals(
            InitialUrlResult("http://127.0.0.1:3390", replacedInsecure = false, replacedLoopback = false),
            ServerUrl.resolveInitialUrl("http://127.0.0.1:3390", ""),
        )
        assertEquals(
            InitialUrlResult("http://localhost:3340", replacedInsecure = false, replacedLoopback = false),
            ServerUrl.resolveInitialUrl("http://localhost:3340", ""),
        )
        // http 非 loopback：依既有行為改回預設或清空並標記 replacedInsecure
        assertEquals(
            InitialUrlResult(def, replacedInsecure = true),
            ServerUrl.resolveInitialUrl("http://192.168.1.5:3300", def),
        )
        assertEquals(
            InitialUrlResult(def, replacedInsecure = true),
            ServerUrl.resolveInitialUrl("http://10.0.0.8:3300", def),
        )
        assertEquals(
            InitialUrlResult("", replacedInsecure = true),
            ServerUrl.resolveInitialUrl("http://192.168.1.5:3300", ""),
        )
    }
}
