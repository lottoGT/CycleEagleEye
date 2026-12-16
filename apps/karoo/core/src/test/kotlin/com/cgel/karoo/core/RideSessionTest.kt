package com.cgel.karoo.core

import com.cgel.karoo.core.Fixtures.HOUR
import com.cgel.karoo.core.Fixtures.MINUTE
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import kotlin.random.Random
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue

class RideSessionTest {
    private val t0 = 1_763_190_000_000L
    private val clock = FakeClock(t0)
    private val server = FakeServer(clock)
    private val store = InMemoryPairingStore()

    private val noJitter = object : Random() {
        override fun nextBits(bitCount: Int) = 0
        override fun nextDouble() = 0.5
    }

    private fun controller(s: PairingStore = store) = RideSessionController(
        store = s,
        apiFor = { ApiClient(it, server) },
        clock = clock.fn,
        config = SessionConfig(tickMs = 2_500, bufferCapacity = 100),
        backoff = Backoff(baseMs = 2_000, maxMs = 60_000, random = noJitter),
    )

    private suspend fun pairedAndRiding(): RideSessionController {
        val c = controller()
        assertIs<PairOutcome.Success>(c.pair(Fixtures.URL, Fixtures.CODE))
        c.setRecording(true)
        return c
    }

    /** 模擬 Karoo 每秒推定位，每 2.5 秒跑一次 tick */
    private suspend fun ride(c: RideSessionController, ticks: Int) {
        repeat(ticks) {
            c.sampler.onLocation(25.1, 121.4, 10.0, clock.now)
            c.sampler.onHeartRate(150.0, clock.now)
            c.tick()
            clock.advance(2_500)
        }
    }

    // ───────── 配對 ─────────

    @Test
    fun pairingSavesTokenAndEvent() = runTest {
        val c = controller()
        val out = c.pair("ride.example.ts.net/", " 123 456 ")
        assertIs<PairOutcome.Success>(out)
        assertEquals(Fixtures.TOKEN, store.load()!!.riderToken)
        assertEquals("https://ride.example.ts.net", store.load()!!.serverUrl)
        assertEquals("北海岸約騎", c.pairing!!.event.title)
        val s = assertIs<SessionState.Waiting>(c.state.value)
        assertEquals(WaitReason.NOT_RECORDING, s.reason)
        assertEquals("""{"pairingCode":"123456"}""", server.requests.single().body)
    }

    @Test
    fun pairingErrors() = runTest {
        val c = controller()
        assertEquals(PairOutcome.InvalidCode, c.pair(Fixtures.URL, "12345"))
        assertEquals(PairOutcome.InvalidUrl, c.pair("ftp://x", Fixtures.CODE))
        assertEquals(0, server.requests.size)
        assertEquals(PairOutcome.NotFound, c.pair(Fixtures.URL, "999999"))
        server.offline = true
        assertIs<PairOutcome.Failed>(c.pair(Fixtures.URL, Fixtures.CODE))
        assertEquals(SessionState.Unpaired, c.state.value)
        assertNull(store.load())
    }

    @Test
    fun unpairClearsStorage() = runTest {
        val c = pairedAndRiding()
        c.unpair()
        assertEquals(SessionState.Unpaired, c.state.value)
        assertNull(store.load())
        assertFalse(c.collectSensors.value)
    }

    @Test
    fun restoresPairingOnRestart() = runTest {
        pairedAndRiding()
        val again = controller()
        assertEquals(Fixtures.TOKEN, again.pairing!!.riderToken)
        assertIs<SessionState.Waiting>(again.state.value)
    }

    // ───────── 上傳 ─────────

    @Test
    fun doesNotCollectOrUploadWhenNotRecording() = runTest {
        val c = controller()
        c.pair(Fixtures.URL, Fixtures.CODE)
        ride(c, 4)
        assertFalse(c.collectSensors.value)
        assertTrue(server.telemetryRequests().isEmpty())
    }

    @Test
    fun uploadsWithBearerTokenWhileRiding() = runTest {
        val c = pairedAndRiding()
        assertTrue(c.collectSensors.value)
        ride(c, 3)
        val reqs = server.telemetryRequests()
        assertEquals(3, reqs.size)
        assertEquals("Bearer ${Fixtures.TOKEN}", reqs[0].headers["Authorization"])
        assertEquals(3, server.acceptedReports.size)
        assertEquals(150, server.acceptedReports[0].hrBpm)
        assertNull(server.acceptedReports[0].powerW)
        val s = assertIs<SessionState.Uploading>(c.state.value)
        assertEquals(0, s.pending)
        assertFalse(s.offline)
    }

    @Test
    fun beforeWindowDoesNotUpload() = runTest {
        server.event = Fixtures.event(t0, startsAt = t0 + HOUR)
        val c = pairedAndRiding()
        ride(c, 3)
        assertEquals(WaitReason.BEFORE_WINDOW, assertIs<SessionState.Waiting>(c.state.value).reason)
        assertFalse(c.collectSensors.value)
        assertTrue(server.telemetryRequests().isEmpty())
        // 開始前 30 分鐘開始上傳
        clock.now = t0 + 30 * MINUTE
        ride(c, 1) // 這一拍才開始訂閱感測器，之前送來的定位不收
        assertIs<SessionState.Uploading>(c.state.value)
        assertTrue(c.collectSensors.value)
        ride(c, 1)
        assertEquals(1, server.telemetryRequests().size)
    }

    @Test
    fun bufferedWhileOfflineThenFlushedInBatchesOfFifty() = runTest {
        val c = pairedAndRiding()
        server.offline = true
        ride(c, 60) // 150 秒
        val s = assertIs<SessionState.Uploading>(c.state.value)
        assertTrue(s.offline)
        assertEquals(60, s.pending)
        assertTrue(server.acceptedReports.isEmpty())

        server.offline = false
        clock.advance(60_000) // 越過退避
        ride(c, 1)
        // 61 筆 = 50 + 11，同一個 tick 內送兩批
        val batches = server.telemetryRequests().takeLast(2)
        assertTrue(batches.all { it.body!!.length > 0 })
        assertEquals(61, server.acceptedReports.size)
        assertEquals(server.acceptedReports.sortedBy { it.ts }, server.acceptedReports, "先送最舊的")
        assertEquals(0, assertIs<SessionState.Uploading>(c.state.value).pending)
    }

    @Test
    fun retriesWithBackoffNotEveryTick() = runTest {
        val c = pairedAndRiding()
        server.offline = true
        ride(c, 1) // 失敗 → 2s 後
        ride(c, 1) // 2.5s：重試，失敗 → 4s
        ride(c, 1) // 5s：還沒到 (2.5+4=6.5)
        ride(c, 1) // 7.5s：重試，失敗 → 8s
        ride(c, 4) // 10, 12.5, 15 不試；15.5 之後才試
        assertEquals(4, server.telemetryRequests().size)
    }

    @Test
    fun bufferCapacityDropsOldest() = runTest {
        val c = pairedAndRiding() // capacity 100
        server.offline = true
        ride(c, 130)
        val s = assertIs<SessionState.Uploading>(c.state.value)
        assertEquals(100, s.pending)
        assertEquals(30, s.dropped)
    }

    @Test
    fun serverErrorKeepsDataAndRetries() = runTest {
        val c = pairedAndRiding()
        server.respond("POST /api/events/ev1/telemetry") { HttpResult.Response(502, "bad gateway".toByteArray()) }
        ride(c, 2)
        assertEquals(2, assertIs<SessionState.Uploading>(c.state.value).pending)
        server.clearOverride("POST /api/events/ev1/telemetry")
        clock.advance(10_000)
        ride(c, 1)
        assertEquals(3, server.acceptedReports.size)
    }

    @Test
    fun partiallyAcceptedBatchIsNotResent() = runTest {
        val c = pairedAndRiding()
        server.offline = true
        ride(c, 5)
        server.offline = false
        server.respond("POST /api/events/ev1/telemetry") { FakeServer.ok("""{"accepted":2,"status":"live"}""") }
        clock.advance(60_000)
        ride(c, 1)
        assertEquals(0, assertIs<SessionState.Uploading>(c.state.value).pending)
        val sent = server.telemetryRequests().size
        ride(c, 1)
        assertEquals(sent + 1, server.telemetryRequests().size, "下一拍只送新的一筆，不重送")
        assertTrue(server.telemetryRequests().last().body!!.split("\"ts\"").size == 2)
    }

    @Test
    fun badRequestDropsThatBatch() = runTest {
        val c = pairedAndRiding()
        server.respond("POST /api/events/ev1/telemetry") { FakeServer.err(400, "bad_request") }
        ride(c, 1)
        assertEquals(0, assertIs<SessionState.Uploading>(c.state.value).pending)
    }

    @Test
    fun rideNotLiveWaitsThenRetries() = runTest {
        val c = pairedAndRiding()
        server.respond("POST /api/events/ev1/telemetry") { FakeServer.err(409, ErrorCodes.RIDE_NOT_LIVE) }
        ride(c, 1)
        val s = assertIs<SessionState.Waiting>(c.state.value)
        assertEquals(WaitReason.NOT_LIVE, s.reason)
        assertFalse(c.collectSensors.value)
        ride(c, 10) // 25 秒內不再送
        assertEquals(1, server.telemetryRequests().size)
        server.clearOverride("POST /api/events/ev1/telemetry")
        clock.advance(40_000)
        ride(c, 1)
        assertIs<SessionState.Uploading>(c.state.value)
        ride(c, 1)
        assertTrue(server.acceptedReports.isNotEmpty())
    }

    @Test
    fun unauthorizedRequiresRepairing() = runTest {
        val c = pairedAndRiding()
        server.respond("POST /api/events/ev1/telemetry") { FakeServer.err(401, "unauthorized") }
        ride(c, 1)
        assertIs<SessionState.Rejected>(c.state.value)
        assertFalse(c.collectSensors.value)
        ride(c, 5)
        assertEquals(1, server.telemetryRequests().size)
    }

    // ───────── 結束即停止（隱私承諾） ─────────

    private fun assertFullyStopped(c: RideSessionController) {
        assertIs<SessionState.Ended>(c.state.value)
        assertFalse(c.collectSensors.value, "感測器必須取消訂閱")
        c.sampler.onLocation(25.0, 121.0, null, clock.now)
        assertNull(c.sampler.sample(clock.now), "結束後取樣器不收任何輸入")
        assertEquals(0, c.pendingCount, "暫存必須清空")
    }

    @Test
    fun rideEndedResponseStopsEverything() = runTest {
        val c = pairedAndRiding()
        ride(c, 2)
        server.respond("POST /api/events/ev1/telemetry") { FakeServer.err(409, ErrorCodes.RIDE_ENDED) }
        val ended = mutableListOf<EndReason>()
        val job = backgroundScope.launchCollect(c, ended)
        ride(c, 1)
        assertFullyStopped(c)
        assertEquals(EndReason.SERVER, (c.state.value as SessionState.Ended).reason)
        assertEquals(listOf(EndReason.SERVER), ended, "要通知 UI 提示車手")
        val count = server.requests.size
        ride(c, 20)
        assertEquals(count, server.requests.size, "結束後不能再發任何請求")
        c.setRecording(true)
        ride(c, 2)
        assertEquals(count, server.requests.size)
        assertFullyStopped(c)
        job.cancel()
    }

    @Test
    fun endsByLocalClockEvenWhenOffline() = runTest {
        server.event = Fixtures.event(t0, endsAt = t0 + 10 * MINUTE)
        val c = pairedAndRiding()
        server.offline = true
        ride(c, 10)
        val before = server.requests.size
        clock.now = t0 + 10 * MINUTE
        ride(c, 1)
        assertFullyStopped(c)
        assertEquals(EndReason.TIME_UP, (c.state.value as SessionState.Ended).reason)
        assertEquals(before, server.requests.size, "到 endsAt 的那一刻不再嘗試上傳")
        server.offline = false
        ride(c, 10)
        assertEquals(before, server.requests.size)
    }

    @Test
    fun endedSurvivesRestartEvenIfClockGoesBack() = runTest {
        val c = pairedAndRiding()
        c.end(EndReason.SERVER)
        clock.now = t0 - HOUR // 車錶時鐘被調回去
        val again = controller()
        again.setRecording(true)
        ride(again, 5)
        assertIs<SessionState.Ended>(again.state.value)
        assertFalse(again.collectSensors.value)
        assertTrue(server.telemetryRequests().isEmpty())
    }

    @Test
    fun responseWithEndedStatusStops() = runTest {
        val c = pairedAndRiding()
        server.respond("POST /api/events/ev1/telemetry") { FakeServer.ok("""{"accepted":1,"status":"ended"}""") }
        ride(c, 1)
        assertFullyStopped(c)
    }

    @Test
    fun pairingToAlreadyEndedEventGoesStraightToEnded() = runTest {
        server.event = Fixtures.event(t0 - 5 * HOUR, endsAt = t0 - HOUR)
        val c = controller()
        assertIs<PairOutcome.Success>(c.pair(Fixtures.URL, Fixtures.CODE))
        c.setRecording(true)
        ride(c, 3)
        assertFullyStopped(c)
        assertTrue(server.telemetryRequests().isEmpty())
    }

    @Test
    fun snapshotWithEndedStatusStops() = runTest {
        val c = pairedAndRiding()
        c.onSnapshot(Fixtures.snapshot(server.event, server.rider, clock.now, EventStatus.ENDED))
        assertFullyStopped(c)
    }

    @Test
    fun serverClockAheadEndsEarlierNeverLater() = runTest {
        server.event = Fixtures.event(t0, endsAt = t0 + 10 * MINUTE)
        val c = pairedAndRiding()
        // 伺服器時鐘快 2 分鐘
        c.onSnapshot(Fixtures.snapshot(server.event, server.rider, clock.now + 2 * MINUTE))
        clock.now = t0 + 8 * MINUTE + 1
        ride(c, 1)
        assertIs<SessionState.Ended>(c.state.value)
    }

    @Test
    fun hostShorteningTheRideViaSnapshotIsHonoured() = runTest {
        val c = pairedAndRiding()
        val shortened = server.event.copy(endsAt = clock.now + MINUTE)
        c.onSnapshot(Fixtures.snapshot(shortened, server.rider, clock.now))
        clock.advance(MINUTE)
        ride(c, 1)
        assertIs<SessionState.Ended>(c.state.value)
    }

    // ───────── 完成約騎（rider_finished）與換活動 ─────────

    @Test
    fun riderFinishedStopsEverythingWithoutAutoPollAndResumesWhenPhoneResumes() = runTest {
        val c = pairedAndRiding()
        val poller = SnapshotPoller(c, clock.fn)
        ride(c, 1)
        assertEquals(1, server.acceptedReports.size)

        // 手機按「完成約騎」→ 伺服器對 telemetry 回 409 rider_finished
        server.rider = server.rider.copy(finishedAt = clock.now)
        ride(c, 1)

        assertIs<SessionState.Finished>(c.state.value)
        assertFalse(c.collectSensors.value, "完成約騎後必須取消訂閱感測器")
        c.sampler.onLocation(25.0, 121.0, null, clock.now)
        assertNull(c.sampler.sample(clock.now), "完成約騎後取樣器不收輸入")
        assertEquals(0, c.pendingCount)
        assertFalse(store.isEnded(server.event.id), "活動還沒結束，不能標記成 ended_event_ids")

        val reqsBefore = server.requests.size
        ride(c, 5)
        assertFalse(poller.pollOnce(), "已完成狀態不自動輪詢")
        assertEquals(reqsBefore, server.requests.size, "停止後不自動重送或輪詢")

        // 手機還沒按「繼續騎」時按「繼續上傳」→ 維持 Finished
        assertEquals(ResumeOutcome.StillFinished, c.resume())
        assertIs<SessionState.Finished>(c.state.value)
        assertFalse(c.collectSensors.value)

        // 手機按「繼續騎」→ 按「繼續上傳」恢復
        server.rider = server.rider.copy(finishedAt = null)
        assertEquals(ResumeOutcome.Resumed, c.resume())
        assertIs<SessionState.Uploading>(c.state.value)
        assertTrue(c.collectSensors.value)
        assertNull(store.load()!!.rider.finishedAt)

        ride(c, 1)
        assertEquals(2, server.acceptedReports.size)
    }

    @Test
    fun finishedStateSurvivesRestartAndEndsAtEndsAt() = runTest {
        server.event = Fixtures.event(t0, endsAt = t0 + 10 * MINUTE)
        val c = pairedAndRiding()
        server.rider = server.rider.copy(finishedAt = clock.now)
        ride(c, 1)
        assertIs<SessionState.Finished>(c.state.value)

        val restarted = controller()
        assertIs<SessionState.Finished>(restarted.state.value)
        assertFalse(restarted.collectSensors.value)

        clock.now = t0 + 10 * MINUTE
        restarted.tick()
        assertIs<SessionState.Ended>(restarted.state.value)
    }

    @Test
    fun unpairAndSwitchEventResetStateWhileKeepingServerUrl() = runTest {
        val ev2 = Fixtures.event(clock.now).copy(id = "ev2", title = "陽明山約騎")
        val rd2 = Fixtures.rider("rd2").copy(eventId = "ev2")
        server.secondaryPairing = Triple(Fixtures.CODE_2, ev2, rd2)

        // 先配對 ev2（已結束後點「配對新活動」清掉配對資料但保留網址）
        val c = controller()
        assertIs<PairOutcome.Success>(c.pair(Fixtures.URL, Fixtures.CODE_2))
        c.setRecording(true)
        c.end(EndReason.SERVER)
        c.unpair()
        assertEquals(SessionState.Unpaired, c.state.value)
        assertNull(store.load())
        assertEquals(Fixtures.URL, store.lastServerUrl)

        // 用保留的網址配對 ev1
        assertIs<PairOutcome.Success>(c.pair(store.lastServerUrl, Fixtures.CODE))
        assertEquals("ev1", c.pairing!!.eventId)
        assertEquals(0, c.pendingCount)

        // 上傳途中斷線累積 pending，再透過 switchEvent 換到 ev3，舊活動解除配對、清除狀態並保留網址
        val ev3 = Fixtures.event(clock.now).copy(id = "ev3", title = "風櫃嘴約騎")
        val rd3 = Fixtures.rider("rd3").copy(eventId = "ev3")
        server.secondaryPairing = Triple(Fixtures.CODE_2, ev3, rd3)
        server.offline = true
        ride(c, 3)
        assertEquals(3, assertIs<SessionState.Uploading>(c.state.value).pending)

        server.offline = false
        c.finishRider()
        assertIs<SessionState.Finished>(c.state.value)
        assertIs<PairOutcome.Success>(c.switchEvent(store.lastServerUrl, Fixtures.CODE_2))
        assertEquals("ev3", c.pairing!!.eventId)
        assertNull(c.pairing!!.rider.finishedAt)
        assertEquals(0, c.pendingCount)
        assertEquals(Fixtures.URL, store.lastServerUrl)
        assertIs<SessionState.Uploading>(c.state.value)
    }

    private fun kotlinx.coroutines.CoroutineScope.launchCollect(
        c: RideSessionController,
        into: MutableList<EndReason>,
    ) = launch(kotlinx.coroutines.Dispatchers.Unconfined) {
        c.endedEvents.collect { into += it }
    }
}
