package com.cgel.karoo.core

import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class PoiLoaderTest {
    private val clock = FakeClock(1_763_190_000_000L)
    private val server = FakeServer(clock)
    private val c = RideSessionController(InMemoryPairingStore(), { ApiClient(it, server) }, clock.fn)
    private val loader = PoiLoader(c, { ApiClient(it, server) })

    @Test
    fun loadsOncePerEventWithBearer() = runTest {
        c.pair(Fixtures.URL, Fixtures.CODE)
        assertTrue(loader.ensureLoaded())
        val pois = assertNotNull(loader.pois.value)
        assertEquals(3, pois.size)
        assertEquals("osm-n100", pois.first().id)
        assertEquals("convenience", pois.first().category)
        val req = server.requests.last()
        assertEquals("/api/events/ev1/pois", req.path)
        assertNull(req.query)
        assertEquals("Bearer ${Fixtures.TOKEN}", req.headers["Authorization"])
        assertFalse(loader.ensureLoaded(), "已載入就不再請求")
    }

    @Test
    fun incompleteResultIsShownButFetchedAgain() = runTest {
        c.pair(Fixtures.URL, Fixtures.CODE)
        server.respond("GET /api/events/ev1/pois") { FakeServer.ok(Fixtures.routePoisJson(n = 0, overpassState = "error")) }
        assertTrue(loader.ensureLoaded())
        assertEquals(emptyList(), loader.pois.value, "先顯示拿到的（空的）")
        server.respond("GET /api/events/ev1/pois") { FakeServer.ok(Fixtures.routePoisJson(n = 2, overpassState = "partial")) }
        assertTrue(loader.ensureLoaded(), "不完整就要再抓")
        assertEquals(2, loader.pois.value!!.size)
        server.respond("GET /api/events/ev1/pois") { FakeServer.ok(Fixtures.routePoisJson(n = 3)) }
        assertTrue(loader.ensureLoaded())
        assertEquals(3, loader.pois.value!!.size)
        assertFalse(loader.ensureLoaded(), "完整之後不再請求")
    }

    @Test
    fun networkFailureRetriesNextTime() = runTest {
        c.pair(Fixtures.URL, Fixtures.CODE)
        server.offline = true
        assertTrue(loader.ensureLoaded())
        assertNull(loader.pois.value)
        server.offline = false
        assertTrue(loader.ensureLoaded())
        assertNotNull(loader.pois.value)
    }

    @Test
    fun fallsBackWhenPrimaryCannotDeliver() = runTest {
        val wifi = FakeServer(clock)
        wifi.event = server.event
        c.pair(Fixtures.URL, Fixtures.CODE)
        server.offline = true
        val l = PoiLoader(c, { ApiClient(it, server) }, fallbackApiFor = { ApiClient(it, wifi) })
        l.ensureLoaded()
        assertEquals("/api/events/ev1/pois", wifi.requests.last().path)
        assertNotNull(l.pois.value)
    }

    @Test
    fun refetchesWhenEventChanges() = runTest {
        c.pair(Fixtures.URL, Fixtures.CODE)
        assertTrue(loader.ensureLoaded())
        c.unpair()
        server.event = Fixtures.event(clock.now).copy(id = "ev2")
        c.pair(Fixtures.URL, Fixtures.CODE)
        assertTrue(loader.ensureLoaded(), "換活動要重新抓")
        assertEquals("/api/events/ev2/pois", server.requests.last().path)
        assertEquals("osm-n100", loader.pois.value!!.first().id)
    }

    @Test
    fun routeNotFoundIsEmptyNotError() = runTest {
        c.pair(Fixtures.URL, Fixtures.CODE)
        server.respond("GET /api/events/ev1/pois") { FakeServer.err(404, ErrorCodes.ROUTE_NOT_FOUND) }
        assertTrue(loader.ensureLoaded())
        assertEquals(emptyList(), loader.pois.value)
        assertFalse(loader.ensureLoaded(), "活動沒有路線就快取空清單，不再問")
    }

    @Test
    fun authRejectedCallsOnAuthRejected() = runTest {
        c.pair(Fixtures.URL, Fixtures.CODE)
        server.respond("GET /api/events/ev1/pois") { FakeServer.err(401, "unauthorized") }
        loader.ensureLoaded()
        val s = c.state.value
        assertTrue(s is SessionState.Rejected, "401 要進入 Rejected：${s::class.simpleName}")
        assertFalse(loader.ensureLoaded(), "被拒絕後不再請求")
    }

    @Test
    fun clearedAfterRideEnds() = runTest {
        c.pair(Fixtures.URL, Fixtures.CODE)
        loader.ensureLoaded()
        c.end(EndReason.SERVER)
        val n = server.requests.size
        assertFalse(loader.ensureLoaded())
        assertNull(loader.pois.value)
        assertEquals(n, server.requests.size)
    }
}
