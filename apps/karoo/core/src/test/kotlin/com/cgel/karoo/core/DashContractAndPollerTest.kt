package com.cgel.karoo.core

import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class DashContractTest {
    @Test
    fun decodesFullRiderDashIncludingUnknownQuickId() {
        val json = """
            {
              "serverTime": 1763191000000,
              "status": "live",
              "startsAt": 1763190000000,
              "endsAt": 1763204400000,
              "finished": false,
              "ftpW": 260,
              "rankingMode": "route",
              "rank": 3,
              "rankedCount": 8,
              "gap": { "to": "leader", "meters": 1240.5, "name": "阿明" },
              "wind": {
                "speedMps": 4.2,
                "gustMps": 6.8,
                "fromDeg": 35,
                "time": 1763190900000,
                "kind": "observation"
              },
              "chat": [
                {
                  "id": "c1",
                  "sentAt": 1763190950000,
                  "kind": "rider",
                  "nickname": "小華",
                  "text": "左轉",
                  "quickId": "left"
                },
                {
                  "id": "c2",
                  "sentAt": 1763190960000,
                  "kind": "host",
                  "nickname": "主辦人",
                  "text": "前方施工",
                  "quickId": "some_brand_new_future_quick_id"
                },
                {
                  "id": "c3",
                  "sentAt": 1763190970000,
                  "kind": "spectator",
                  "nickname": "小美",
                  "text": "加油！",
                  "quickId": null
                }
              ],
              "futureField": 123
            }
        """.trimIndent()

        val d = ContractJson.decodeFromString(RiderDashResponse.serializer(), json)
        assertEquals(EventStatus.LIVE, d.status)
        assertEquals(260.0, d.ftpW)
        assertEquals(3, d.rank)
        assertEquals(8, d.rankedCount)
        assertEquals(DashGap("leader", 1240.5, "阿明"), d.gap)
        assertEquals(4.2, d.wind?.speedMps)
        assertEquals(35.0, d.wind?.fromDeg)
        assertEquals("observation", d.wind?.kind)
        assertEquals(3, d.chat.size)
        assertEquals("left", d.chat[0].quickId)
        assertEquals("some_brand_new_future_quick_id", d.chat[1].quickId)
        assertNull(d.chat[2].quickId)
    }

    @Test
    fun decodesMinimalDashWithNullables() {
        val json = """
            {
              "serverTime": 1000,
              "status": "scheduled",
              "startsAt": 2000,
              "endsAt": 5000,
              "finished": false,
              "ftpW": 200,
              "rankingMode": "free",
              "rank": null,
              "rankedCount": 0,
              "gap": null,
              "wind": null,
              "chat": []
            }
        """.trimIndent()

        val d = ContractJson.decodeFromString(RiderDashResponse.serializer(), json)
        assertNull(d.rank)
        assertNull(d.gap)
        assertNull(d.wind)
        assertTrue(d.chat.isEmpty())
    }

    @Test
    fun buildsRiderDashPaths() {
        assertEquals("/api/events/ev1/dash", ApiPaths.riderDash("ev1"))
        assertEquals("/api/events/ev1/dash?afterChatId=c%2F9", ApiPaths.riderDash("ev1", "c/9"))
    }
}

class DashPollerTest {
    private val clock = FakeClock(1_763_190_000_000L)
    private val server = FakeServer(clock)
    private val store = InMemoryPairingStore()
    private val session = RideSessionController(store, { ApiClient(it, server) }, clock.fn)
    private val poller = DashPoller(session, clock.fn)

    private fun dashJson(
        status: String = "live",
        startsAt: Long = server.event.startsAt,
        endsAt: Long = server.event.endsAt,
        finished: Boolean = false,
        ftpW: Double = 255.0,
        chatJson: String = "[]",
    ): String = """
        {
          "serverTime": ${clock.now},
          "status": "$status",
          "startsAt": $startsAt,
          "endsAt": $endsAt,
          "finished": $finished,
          "ftpW": $ftpW,
          "rankingMode": "route",
          "rank": 2,
          "rankedCount": 5,
          "gap": {"to": "leader", "meters": 420.0, "name": "小華"},
          "wind": {"speedMps": 3.5, "gustMps": 5.0, "fromDeg": 180, "time": ${clock.now}, "kind": "forecast"},
          "chat": $chatJson
        }
    """.trimIndent()

    private suspend fun enterUploading() {
        session.pair(Fixtures.URL, Fixtures.CODE)
        session.setRecording(true)
        assertIs<SessionState.Uploading>(session.state.value)
    }

    @Test
    fun pollsOnlyWhenUploading() = runTest {
        // Unpaired
        assertFalse(poller.pollOnce())
        assertTrue(server.requests.isEmpty())

        // Paired but NOT_RECORDING (Waiting)
        session.pair(Fixtures.URL, Fixtures.CODE)
        assertIs<SessionState.Waiting>(session.state.value)
        val before = server.requests.size
        assertFalse(poller.pollOnce())
        assertEquals(before, server.requests.size)

        // Recording -> Uploading
        server.respond("GET /api/events/ev1/dash") { FakeServer.ok(dashJson()) }
        session.setRecording(true)
        assertTrue(poller.pollOnce())
        val req = server.requests.last()
        assertEquals("GET", req.method)
        assertEquals("/api/events/ev1/dash", req.path)
        assertNull(req.query)
        assertEquals("Bearer ${Fixtures.TOKEN}", req.headers["Authorization"])
        assertNotNull(poller.latest.value)
    }

    @Test
    fun tracksAfterChatIdAndRetainsLastFiveMessages() = runTest {
        enterUploading()
        val batch1 = (1..4).joinToString(",") { i ->
            """{"id":"m$i","sentAt":${clock.now - 60_000 + i * 1000},"kind":"rider","nickname":"小華","text":"訊息$i","quickId":null}"""
        }
        server.respond("GET /api/events/ev1/dash") { FakeServer.ok(dashJson(chatJson = "[$batch1]")) }
        assertTrue(poller.pollOnce())
        assertNull(server.requests.last().query)
        assertEquals(listOf("m1", "m2", "m3", "m4"), poller.chatHistory.value.map { it.message.id })

        // Second poll passes afterChatId=m4 and receives m5, m6 -> keeps last 5 (m2..m6)
        clock.advance(15_000)
        val batch2 = """
            {"id":"m5","sentAt":${clock.now},"kind":"rider","nickname":"小華","text":"訊息5","quickId":null},
            {"id":"m6","sentAt":${clock.now + 1000},"kind":"host","nickname":"主辦人","text":"訊息6","quickId":null}
        """.trimIndent()
        server.respond("GET /api/events/ev1/dash") { FakeServer.ok(dashJson(chatJson = "[$batch2]")) }
        assertTrue(poller.pollOnce())
        assertEquals("afterChatId=m4", server.requests.last().query)
        assertEquals(listOf("m2", "m3", "m4", "m5", "m6"), poller.chatHistory.value.map { it.message.id })

        // Highlight lasts 30s on newly received messages
        val m6 = poller.chatHistory.value.last()
        assertTrue(m6.isHighlighted(clock.now))
        assertTrue(m6.isHighlighted(clock.now + 29_999))
        assertFalse(m6.isHighlighted(clock.now + 30_000))

        // Third poll passes afterChatId=m6
        clock.advance(15_000)
        server.respond("GET /api/events/ev1/dash") { FakeServer.ok(dashJson(chatJson = "[]")) }
        assertTrue(poller.pollOnce())
        assertEquals("afterChatId=m6", server.requests.last().query)
    }

    @Test
    fun updatesStartsAtEndsAtAndFtpInRideSession() = runTest {
        enterUploading()
        val newStart = server.event.startsAt - 10 * Fixtures.MINUTE
        val newEnd = server.event.endsAt + 30 * Fixtures.MINUTE
        server.respond("GET /api/events/ev1/dash") {
            FakeServer.ok(dashJson(startsAt = newStart, endsAt = newEnd, ftpW = 280.0))
        }
        assertTrue(poller.pollOnce())
        assertEquals(newStart, session.pairing!!.event.startsAt)
        assertEquals(newEnd, session.pairing!!.event.endsAt)
        assertEquals(280.0, session.pairing!!.rider.ftpW)
        assertEquals(newEnd, store.load()!!.event.endsAt)
    }

    @Test
    fun unauthorized401AndNotFound404RejectSession() = runTest {
        enterUploading()
        server.respond("GET /api/events/ev1/dash") { FakeServer.err(401, "unauthorized") }
        assertTrue(poller.pollOnce())
        assertIs<SessionState.Rejected>(session.state.value)
        assertNull(poller.latest.value)

        // Re-pair and test 404
        val store2 = InMemoryPairingStore()
        val session2 = RideSessionController(store2, { ApiClient(it, server) }, clock.fn)
        val poller2 = DashPoller(session2, clock.fn)
        session2.pair(Fixtures.URL, Fixtures.CODE)
        session2.setRecording(true)
        server.respond("GET /api/events/ev1/dash") { FakeServer.err(404, "event_not_found") }
        assertTrue(poller2.pollOnce())
        assertIs<SessionState.Rejected>(session2.state.value)
        assertNull(poller2.latest.value)
    }

    @Test
    fun highlightsNewAndMechanicalMessagesInHistoryWithoutPopupAndDeduplicates() = runTest {
        enterUploading()

        // Poll 1: 超過 30 秒的歷史訊息不應黃底高亮
        server.respond("GET /api/events/ev1/dash") {
            FakeServer.ok(
                dashJson(
                    chatJson = """[{"id":"old1","sentAt":${clock.now - 60_000},"kind":"rider","nickname":"小華","text":"早安","quickId":null}]""",
                ),
            )
        }
        poller.pollOnce()
        assertEquals(1, poller.chatHistory.value.size)
        assertFalse(poller.chatHistory.value[0].isHighlighted(clock.now))

        // Poll 2: 新訊息（含機械故障）進入欄位並高亮 30 秒，重複 id 不重複加入
        clock.advance(15_000)
        server.respond("GET /api/events/ev1/dash") {
            FakeServer.ok(
                dashJson(
                    chatJson = """[
                        {"id":"o1","sentAt":${clock.now},"kind":"rider","nickname":"小華","text":"前面7-11補給","quickId":null},
                        {"id":"m_mech","sentAt":${clock.now},"kind":"rider","nickname":"大雄","text":"機械故障了","quickId":"mechanical"}
                    ]""",
                ),
            )
        }
        poller.pollOnce()
        assertEquals(listOf("old1", "o1", "m_mech"), poller.chatHistory.value.map { it.message.id })
        assertTrue(poller.chatHistory.value[1].isHighlighted(clock.now))
        assertTrue(poller.chatHistory.value[2].isHighlighted(clock.now))
        assertEquals(DashChatMessage.MECHANICAL_QUICK_ID, poller.chatHistory.value[2].message.quickId)

        // Poll 3: 重複 o1 不會重複加入，且 30 秒後高亮消失
        clock.advance(30_000)
        server.respond("GET /api/events/ev1/dash") {
            FakeServer.ok(
                dashJson(
                    chatJson = """[{"id":"o1","sentAt":${clock.now - 30_000},"kind":"rider","nickname":"小華","text":"前面7-11補給","quickId":null}]""",
                ),
            )
        }
        poller.pollOnce()
        assertEquals(listOf("old1", "o1", "m_mech"), poller.chatHistory.value.map { it.message.id })
        assertFalse(poller.chatHistory.value[1].isHighlighted(clock.now))
        assertFalse(poller.chatHistory.value[2].isHighlighted(clock.now))
    }

    @Test
    fun tracksConsecutiveFailuresRetainsChatAndRecoversOnNextSuccess() = runTest {
        enterUploading()
        assertFalse(poller.hasSyncedOnce.value)
        assertEquals(0, poller.consecutiveFailures.value)

        // 第一次就離線（無網路）
        server.offline = true
        assertTrue(poller.pollOnce())
        assertFalse(poller.hasSyncedOnce.value)
        assertEquals(1, poller.consecutiveFailures.value)
        assertNotNull(poller.lastError.value)
        assertIs<ChatViewState.OfflineEmpty>(
            ChatStatus.resolve(
                sessionState = session.state.value,
                chatHistory = poller.chatHistory.value,
                hasSyncedOnce = poller.hasSyncedOnce.value,
                lastSyncedAtMs = poller.latest.value?.fetchedAt,
                consecutiveFailures = poller.consecutiveFailures.value,
            ),
        )

        // 恢復連線並收到訊息
        server.offline = false
        server.respond("GET /api/events/ev1/dash") {
            FakeServer.ok(
                dashJson(
                    chatJson = """[{"id":"c1","sentAt":${clock.now},"kind":"rider","nickname":"小華","text":"已出發","quickId":null}]""",
                ),
            )
        }
        assertTrue(poller.pollOnce())
        assertTrue(poller.hasSyncedOnce.value)
        assertEquals(0, poller.consecutiveFailures.value)
        assertNull(poller.lastError.value)
        val okState = assertIs<ChatViewState.Messages>(
            ChatStatus.resolve(
                sessionState = session.state.value,
                chatHistory = poller.chatHistory.value,
                hasSyncedOnce = poller.hasSyncedOnce.value,
                lastSyncedAtMs = poller.latest.value?.fetchedAt,
                consecutiveFailures = poller.consecutiveFailures.value,
            ),
        )
        assertNull(okState.offlineBanner)
        assertEquals(1, okState.items.size)

        // 中途又斷線（連續 2 次失敗：網路錯 + 503）：保留舊訊息並帶上離線條
        clock.advance(15_000)
        server.offline = true
        assertTrue(poller.pollOnce())
        assertEquals(1, poller.consecutiveFailures.value)
        server.offline = false
        server.respond("GET /api/events/ev1/dash") { FakeServer.err(503, "unavailable") }
        assertTrue(poller.pollOnce())
        assertEquals(2, poller.consecutiveFailures.value)
        assertEquals(1, poller.chatHistory.value.size)
        val staleState = assertIs<ChatViewState.Messages>(
            ChatStatus.resolve(
                sessionState = session.state.value,
                chatHistory = poller.chatHistory.value,
                hasSyncedOnce = poller.hasSyncedOnce.value,
                lastSyncedAtMs = poller.latest.value?.fetchedAt,
                consecutiveFailures = poller.consecutiveFailures.value,
                formatTimeHm = { "09:15" },
            ),
        )
        assertEquals("離線中．上次更新 09:15", staleState.offlineBanner)

        // 再次恢復連線：離線條自動消失
        clock.advance(15_000)
        server.respond("GET /api/events/ev1/dash") { FakeServer.ok(dashJson(chatJson = "[]")) }
        assertTrue(poller.pollOnce())
        assertEquals(0, poller.consecutiveFailures.value)
        val backOnline = assertIs<ChatViewState.Messages>(
            ChatStatus.resolve(
                sessionState = session.state.value,
                chatHistory = poller.chatHistory.value,
                hasSyncedOnce = poller.hasSyncedOnce.value,
                lastSyncedAtMs = poller.latest.value?.fetchedAt,
                consecutiveFailures = poller.consecutiveFailures.value,
            ),
        )
        assertNull(backOnline.offlineBanner)
    }
}
