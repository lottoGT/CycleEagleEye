package com.cgel.karoo.core

import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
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
    fun encodesQuickChatRequestAndPaths() {
        val encoded = ContractJson.encodeToString(SendQuickChatRequest.serializer(), SendQuickChatRequest("left"))
        assertEquals("""{"quickId":"left"}""", encoded)
        val encodedCustom = ContractJson.encodeToString(SendCustomChatRequest.serializer(), SendCustomChatRequest("前面有狗"))
        assertEquals("""{"text":"前面有狗"}""", encodedCustom)
        assertEquals("/api/events/ev1/dash", ApiPaths.riderDash("ev1"))
        assertEquals("/api/events/ev1/dash?afterChatId=c%2F9", ApiPaths.riderDash("ev1", "c/9"))
        assertEquals("/api/events/ev1/chat", ApiPaths.eventChat("ev1"))
        assertEquals("ok", QuickChat.fromBonusActionId("quick-ok"))
        assertEquals("收到", QuickChat.textOf("ok"))
        assertEquals("turn_wait", QuickChat.fromBonusActionId("quick-turn_wait"))
        assertEquals("left", QuickChat.fromBonusActionId("quick-left"))
        assertEquals("right", QuickChat.fromBonusActionId("quick-right"))
        assertEquals("look", QuickChat.fromBonusActionId("quick-look"))
        assertEquals("pull", QuickChat.fromBonusActionId("quick-pull"))
        assertNull(QuickChat.fromBonusActionId("open-rider-map"))
        assertNull(QuickChat.fromBonusActionId("quick-unknown"))
        assertNull(QuickChat.fromBonusActionId("quick-custom-1"))

        assertEquals(1, QuickChat.customSlotFromBonusActionId("quick-custom-1"))
        assertEquals(2, QuickChat.customSlotFromBonusActionId("quick-custom-2"))
        assertEquals(3, QuickChat.customSlotFromBonusActionId("quick-custom-3"))
        assertNull(QuickChat.customSlotFromBonusActionId("quick-custom-0"))
        assertNull(QuickChat.customSlotFromBonusActionId("quick-custom-4"))
        assertNull(QuickChat.customSlotFromBonusActionId("quick-custom-abc"))
        assertNull(QuickChat.customSlotFromBonusActionId("quick-left"))
    }

    @Test
    fun normalizesCustomQuickChatText() {
        assertNull(QuickChat.normalizeCustomText(null))
        assertNull(QuickChat.normalizeCustomText(""))
        assertNull(QuickChat.normalizeCustomText("   \t\n  "))
        assertEquals("前面有坑", QuickChat.normalizeCustomText("  前面有坑 \n"))

        val exact30 = "a".repeat(30)
        assertEquals(exact30, QuickChat.normalizeCustomText(exact30))
        val over30 = "  " + "b".repeat(35) + "  "
        assertEquals("b".repeat(30), QuickChat.normalizeCustomText(over30))

        val cjkOver30 = "一二三四五六七八九十".repeat(4)
        assertEquals("一二三四五六七八九十".repeat(3), QuickChat.normalizeCustomText(cjkOver30))

        // 截斷點剛好落在代理對中間時不留下半個字元
        val withEmojiAt30 = "a".repeat(29) + "\uD83D\uDEB4" + "xyz"
        assertEquals("a".repeat(29), QuickChat.normalizeCustomText(withEmojiAt30))

        // 截斷後尾巴若有空白要一併去掉
        assertEquals("a".repeat(28), QuickChat.normalizeCustomText("a".repeat(28) + "   bbb"))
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
        assertEquals(QuickChat.MECHANICAL, poller.chatHistory.value[2].message.quickId)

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

        // 快速發話確認提示縮短至 1500 ms
        assertEquals(1_500L, QuickChatSender.CONFIRM_ALERT_DISMISS_MS)
    }
}

class QuickChatSenderTest {
    private val clock = FakeClock(1_763_190_000_000L)
    private val server = FakeServer(clock)
    private val session = RideSessionController(InMemoryPairingStore(), { ApiClient(it, server) }, clock.fn)
    private val poller = DashPoller(session, clock.fn)
    private val sender = QuickChatSender(session, poller, clock.fn)

    @Test
    fun rejectsWhenNotPairedOrEndedOrBeforeWindow() = runTest {
        assertIs<QuickChatResult.NoActiveRide>(sender.send(QuickChat.LEFT))
        assertTrue(server.requests.isEmpty())

        // Paired to future event (before 30 min window)
        server.event = Fixtures.event(clock.now, startsAt = clock.now + 2 * Fixtures.HOUR, endsAt = clock.now + 5 * Fixtures.HOUR)
        session.pair(Fixtures.URL, Fixtures.CODE)
        val before = server.requests.size
        assertIs<QuickChatResult.NoActiveRide>(sender.send(QuickChat.LEFT))
        assertEquals(before, server.requests.size)

        // Ended event
        session.end(EndReason.SERVER)
        assertIs<QuickChatResult.NoActiveRide>(sender.send(QuickChat.LEFT))
        assertEquals(before, server.requests.size)
    }

    @Test
    fun sendsQuickChatAndHandlesAllErrorsWithoutRetrying() = runTest {
        session.pair(Fixtures.URL, Fixtures.CODE)
        session.setRecording(true)

        // Success
        server.respond("POST /api/events/ev1/chat") {
            HttpResult.Response(
                201,
                """{"id":"chat-99","eventId":"ev1","sentAt":${clock.now},"kind":"rider","riderId":"rd1","clientId":null,"nickname":"阿明","text":"左轉","quickId":"left"}""".toByteArray(),
            )
        }
        val ok = assertIs<QuickChatResult.Sent>(sender.send(QuickChat.LEFT))
        assertEquals("左轉", ok.message.text)
        val req = server.requests.last()
        assertEquals("POST", req.method)
        assertEquals("/api/events/ev1/chat", req.path)
        assertEquals("""{"quickId":"left"}""", req.body)
        assertEquals("Bearer ${Fixtures.TOKEN}", req.headers["Authorization"])

        // 409 chat_closed (sent exactly once)
        val n1 = server.requests.size
        server.respond("POST /api/events/ev1/chat") { FakeServer.err(409, ErrorCodes.CHAT_CLOSED) }
        val closed = assertIs<QuickChatResult.Failed>(sender.send(QuickChat.RIGHT))
        assertEquals(QuickChatFailure.CLOSED, closed.failure)
        assertEquals("聊天未開放", closed.userMessage)
        assertEquals(n1 + 1, server.requests.size)

        // 429 chat_too_fast (sent exactly once)
        val n2 = server.requests.size
        server.respond("POST /api/events/ev1/chat") { FakeServer.err(429, ErrorCodes.CHAT_TOO_FAST) }
        val fast = assertIs<QuickChatResult.Failed>(sender.send(QuickChat.PULL))
        assertEquals(QuickChatFailure.TOO_FAST, fast.failure)
        assertEquals("太快了", fast.userMessage)
        assertEquals(n2 + 1, server.requests.size)

        // 403 chat_muted (sent exactly once)
        val n3 = server.requests.size
        server.respond("POST /api/events/ev1/chat") { FakeServer.err(403, ErrorCodes.CHAT_MUTED) }
        val muted = assertIs<QuickChatResult.Failed>(sender.send(QuickChat.LOOK))
        assertEquals(QuickChatFailure.MUTED, muted.failure)
        assertEquals("被禁言", muted.userMessage)
        assertEquals(n3 + 1, server.requests.size)

        // Network error (sent exactly once, no retry)
        val n4 = server.requests.size
        server.offline = true
        val net = assertIs<QuickChatResult.Failed>(sender.send(QuickChat.TURN_WAIT))
        assertEquals(QuickChatFailure.NETWORK, net.failure)
        assertEquals("沒有網路", net.userMessage)
        assertEquals(n4 + 1, server.requests.size)
    }

    @Test
    fun sendsOkQuickChat() = runTest {
        session.pair(Fixtures.URL, Fixtures.CODE)
        session.setRecording(true)

        server.respond("POST /api/events/ev1/chat") {
            HttpResult.Response(
                201,
                """{"id":"chat-ok","eventId":"ev1","sentAt":${clock.now},"kind":"rider","riderId":"rd1","clientId":null,"nickname":"阿明","text":"收到","quickId":"ok"}""".toByteArray(),
            )
        }
        val ok = assertIs<QuickChatResult.Sent>(sender.send(quickId = QuickChat.OK))
        assertEquals("收到", ok.message.text)
        assertEquals("""{"quickId":"ok"}""", server.requests.last().body)
    }

    @Test
    fun sendsCustomTextTrimmedAndTruncatedAndSkipsUnsetOrBlank() = runTest {
        session.pair(Fixtures.URL, Fixtures.CODE)
        session.setRecording(true)

        // 未設定（null）與只有空白：不發請求
        val before = server.requests.size
        assertIs<QuickChatResult.NotConfigured>(sender.send(text = null))
        assertIs<QuickChatResult.NotConfigured>(sender.send(quickId = null, text = null))
        assertIs<QuickChatResult.NotConfigured>(sender.send(text = "   \t\n  "))
        assertEquals(before, server.requests.size)

        // quickId 與 text 不能同時給
        assertFailsWith<IllegalArgumentException> {
            sender.send(quickId = QuickChat.OK, text = "自訂")
        }
        assertEquals(before, server.requests.size)

        // 正常自訂文字：去掉前後空白後以 {"text":...} 送出
        server.respond("POST /api/events/ev1/chat") {
            HttpResult.Response(
                201,
                """{"id":"chat-c1","eventId":"ev1","sentAt":${clock.now},"kind":"rider","riderId":"rd1","clientId":null,"nickname":"阿明","text":"前面有積水","quickId":null}""".toByteArray(),
            )
        }
        val sent = assertIs<QuickChatResult.Sent>(sender.send(text = "  前面有積水 \n"))
        assertEquals("前面有積水", sent.message.text)
        assertEquals("""{"text":"前面有積水"}""", server.requests.last().body)

        // 超過 30 字會截斷至 30 字再送出
        val longText = "一二三四五六七八九十".repeat(4)
        val expected30 = "一二三四五六七八九十".repeat(3)
        server.respond("POST /api/events/ev1/chat") {
            HttpResult.Response(
                201,
                """{"id":"chat-c2","eventId":"ev1","sentAt":${clock.now},"kind":"rider","riderId":"rd1","clientId":null,"nickname":"阿明","text":"$expected30","quickId":null}""".toByteArray(),
            )
        }
        val sentLong = assertIs<QuickChatResult.Sent>(sender.send(text = longText))
        assertEquals(expected30, sentLong.message.text)
        assertEquals("""{"text":"$expected30"}""", server.requests.last().body)

        // 活動結束時自訂文字也會回 NoActiveRide，不發請求
        session.end(EndReason.SERVER)
        val nEnd = server.requests.size
        assertIs<QuickChatResult.NoActiveRide>(sender.send(text = "結束測試"))
        assertEquals(nEnd, server.requests.size)
    }
}
