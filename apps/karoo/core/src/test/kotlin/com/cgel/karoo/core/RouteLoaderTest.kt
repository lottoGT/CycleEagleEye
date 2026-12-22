package com.cgel.karoo.core

import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class RouteLoaderTest {
    private val clock = FakeClock(1_763_190_000_000L)
    private val server = FakeServer(clock)
    private val c = RideSessionController(InMemoryPairingStore(), { ApiClient(it, server) }, clock.fn)
    private val loader = RouteLoader(c, { ApiClient(it, server) })

    @Test
    fun loadsOncePerEventWithBearer() = runTest {
        c.pair(Fixtures.URL, Fixtures.CODE)
        assertTrue(loader.ensureLoaded())
        val shape = assertNotNull(loader.route.value)
        assertEquals("ev1", shape.eventId)
        assertEquals(3, shape.points.size)
        assertEquals(25.0 to 121.5, shape.points.first())
        assertEquals(22.2, shape.totalDistanceM!!, 1e-6)
        val req = server.requests.last()
        assertEquals("/api/events/ev1/route", req.path)
        assertEquals("maxPoints=${RouteLoader.PRIMARY_MAX_POINTS}", req.query)
        assertEquals("Bearer ${Fixtures.TOKEN}", req.headers["Authorization"])
        assertFalse(loader.ensureLoaded(), "已載入就不再請求")
    }

    @Test
    fun eventWithoutRouteIsCachedAsEmpty() = runTest {
        server.event = server.event.copy(routeId = null)
        c.pair(Fixtures.URL, Fixtures.CODE)
        assertFalse(loader.ensureLoaded())
        assertEquals(emptyList(), loader.route.value!!.points)
        assertNull(loader.route.value!!.totalDistanceM)
    }

    @Test
    fun routeNotFoundIsEmptyNotError() = runTest {
        c.pair(Fixtures.URL, Fixtures.CODE)
        server.respond("GET /api/events/ev1/route") { FakeServer.err(404, ErrorCodes.ROUTE_NOT_FOUND) }
        loader.ensureLoaded()
        assertEquals(emptyList(), loader.route.value!!.points)
        assertNull(loader.route.value!!.totalDistanceM)
    }

    @Test
    fun networkFailureRetriesNextTime() = runTest {
        c.pair(Fixtures.URL, Fixtures.CODE)
        server.offline = true
        assertTrue(loader.ensureLoaded())
        assertNull(loader.route.value)
        assertNotNull(loader.lastError.value)
        server.offline = false
        assertTrue(loader.ensureLoaded())
        assertNotNull(loader.route.value)
        assertNull(loader.lastError.value)
    }

    @Test
    fun clearedAfterRideEnds() = runTest {
        c.pair(Fixtures.URL, Fixtures.CODE)
        loader.ensureLoaded()
        c.end(EndReason.SERVER)
        val n = server.requests.size
        assertFalse(loader.ensureLoaded())
        assertNull(loader.route.value)
        assertEquals(n, server.requests.size)
    }

    @Test
    fun thinKeepsEndpointsAndRespectsLimit() {
        // 10 km 直線，每 1 m 一點
        val pts = (0..10_000).map { (25.0 + it * 0.000009) to 121.5 }
        val out = RouteLoader.thin(pts, maxPoints = 1500)
        assertTrue(out.size <= 1500, "size ${out.size}")
        assertEquals(pts.first(), out.first())
        assertEquals(pts.last(), out.last())
        assertTrue(out.all { it in pts }, "只刪點，不產生新點")
    }

    @Test
    fun thinLeavesSmallRoutesAlone() {
        val pts = listOf(25.0 to 121.0, 25.1 to 121.1)
        assertEquals(pts, RouteLoader.thin(pts, 1500))
    }

    @Test
    fun fallbackRequestHasNoQueryWhenPrimaryFails() = runTest {
        val wifi = FakeServer(clock)
        wifi.event = server.event
        // 配對走 server，要在 offline 之前
        c.pair(Fixtures.URL, Fixtures.CODE)
        server.offline = true
        val l = RouteLoader(c, { ApiClient(it, server) }, fallbackApiFor = { ApiClient(it, wifi) })
        l.ensureLoaded()
        assertEquals("/api/events/ev1/route", wifi.requests.last().path)
        assertNull(wifi.requests.last().query)
        assertNotNull(l.route.value)
    }

    @Test
    fun fallsBackWhenPrimaryCannotDeliver() = runTest {
        c.pair(Fixtures.URL, Fixtures.CODE)
        // 主要傳輸層回了被截斷的 JSON（模擬 Karoo 的大小上限）
        val truncating = HttpTransport { HttpResult.Response(200, "{\"id\":\"r1\",\"na".toByteArray()) }
        val l = RouteLoader(c, { ApiClient(it, truncating) }, fallbackApiFor = { ApiClient(it, server) })
        l.ensureLoaded()
        assertEquals(3, l.route.value!!.points.size)
    }
}
