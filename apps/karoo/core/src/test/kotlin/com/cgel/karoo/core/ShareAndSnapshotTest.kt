package com.cgel.karoo.core

import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class ShareMetricsTest {
    private val clock = FakeClock(1_763_190_000_000L)
    private val server = FakeServer(clock)
    private val store = InMemoryPairingStore()
    private val c = RideSessionController(store, { ApiClient(it, server) }, clock.fn)

    @Test
    fun successUpdatesAndPersists() = runTest {
        c.pair(Fixtures.URL, Fixtures.CODE)
        assertTrue(c.pairing!!.rider.shareMetrics)
        assertFalse(c.setShareMetrics(false))
        assertFalse(c.pairing!!.rider.shareMetrics)
        assertFalse(store.load()!!.rider.shareMetrics)
        val req = server.requests.last()
        assertEquals("PATCH", req.method)
        assertEquals("/api/events/ev1/riders/me", req.path)
        assertEquals("""{"shareMetrics":false}""", req.body)
        assertEquals("Bearer ${Fixtures.TOKEN}", req.headers["Authorization"])
        assertFalse(c.shareMetricsPending.value)
    }

    @Test
    fun networkFailureKeepsActualValue() = runTest {
        c.pair(Fixtures.URL, Fixtures.CODE)
        server.offline = true
        assertTrue(c.setShareMetrics(false), "失敗時回傳實際（未改變）的值")
        assertTrue(c.pairing!!.rider.shareMetrics)
        assertFalse(c.shareMetricsPending.value)
    }

    @Test
    fun serverErrorKeepsActualValue() = runTest {
        c.pair(Fixtures.URL, Fixtures.CODE)
        server.respond("PATCH /api/events/ev1/riders/me") { HttpResult.Response(500, null) }
        assertTrue(c.setShareMetrics(false))
        assertTrue(c.pairing!!.rider.shareMetrics)
    }

    @Test
    fun emptySuccessBodyMeansRequestedValueApplied() = runTest {
        c.pair(Fixtures.URL, Fixtures.CODE)
        server.respond("PATCH /api/events/ev1/riders/me") { HttpResult.Response(204, null) }
        assertFalse(c.setShareMetrics(false))
        assertFalse(c.pairing!!.rider.shareMetrics)
    }

    @Test
    fun snapshotSyncsValueChangedElsewhere() = runTest {
        c.pair(Fixtures.URL, Fixtures.CODE)
        // 車手在手機網頁上關掉了
        c.onSnapshot(Fixtures.snapshot(server.event, server.rider.copy(shareMetrics = false), clock.now))
        assertFalse(c.pairing!!.rider.shareMetrics)
    }
}

class SnapshotPollerTest {
    private val clock = FakeClock(1_763_190_000_000L)
    private val server = FakeServer(clock)
    private val c = RideSessionController(InMemoryPairingStore(), { ApiClient(it, server) }, clock.fn)
    private val poller = SnapshotPoller(c, clock.fn)

    @Test
    fun doesNothingWhenUnpaired() = runTest {
        assertFalse(poller.pollOnce())
        assertTrue(server.requests.isEmpty())
    }

    @Test
    fun fetchesSnapshotWithToken() = runTest {
        c.pair(Fixtures.URL, Fixtures.CODE)
        assertTrue(poller.pollOnce())
        val req = server.requests.last()
        assertEquals("GET", req.method)
        assertEquals("/api/events/ev1/snapshot", req.path)
        assertEquals("Bearer ${Fixtures.TOKEN}", req.headers["Authorization"])
        val snap = assertNotNull(poller.latest.value)
        assertEquals(2, snap.snapshot.states.size)
        assertEquals(clock.now, snap.fetchedAt)
    }

    @Test
    fun networkErrorKeepsLastSnapshot() = runTest {
        c.pair(Fixtures.URL, Fixtures.CODE)
        poller.pollOnce()
        server.offline = true
        poller.pollOnce()
        assertNotNull(poller.latest.value)
        assertNotNull(poller.lastError.value)
    }

    @Test
    fun endedSnapshotClearsMapAndStopsPolling() = runTest {
        c.pair(Fixtures.URL, Fixtures.CODE)
        poller.pollOnce()
        server.event = server.event.copy(status = EventStatus.ENDED)
        poller.pollOnce()
        assertIs<SessionState.Ended>(c.state.value)
        assertNull(poller.latest.value, "結束後不再顯示其他人的位置")
        val n = server.requests.size
        assertFalse(poller.pollOnce())
        assertEquals(n, server.requests.size)
    }

    @Test
    fun rideEndedErrorStops() = runTest {
        c.pair(Fixtures.URL, Fixtures.CODE)
        server.respond("GET /api/events/ev1/snapshot") { FakeServer.err(409, ErrorCodes.RIDE_ENDED) }
        poller.pollOnce()
        assertIs<SessionState.Ended>(c.state.value)
    }
}
