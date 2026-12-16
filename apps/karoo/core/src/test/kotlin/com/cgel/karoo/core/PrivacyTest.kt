package com.cgel.karoo.core

import kotlinx.coroutines.test.runTest
import kotlinx.serialization.decodeFromString
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class PrivacyTest {
    private val clock = FakeClock(1_763_190_000_000L)
    private val server = FakeServer(clock)
    private val store = InMemoryPairingStore()
    private val c = RideSessionController(store, { ApiClient(it, server) }, clock.fn)

    @Test
    fun setPrivacySendsBothFlagsAndPersists() = runTest {
        c.pair(Fixtures.URL, Fixtures.CODE)
        assertEquals(false to true, c.setPrivacy(false, true))
        assertFalse(c.pairing!!.rider.heartRateShared)
        assertTrue(c.pairing!!.rider.powerShared)
        assertFalse(c.pairing!!.rider.shareMetrics)
        assertFalse(store.load()!!.rider.heartRateShared)
        val req = server.requests.last()
        assertEquals("PATCH", req.method)
        assertEquals("/api/events/ev1/riders/me", req.path)
        assertEquals("""{"shareHeartRate":false,"sharePower":true}""", req.body)
        assertEquals("Bearer ${Fixtures.TOKEN}", req.headers["Authorization"])
        assertFalse(c.shareMetricsPending.value)
    }

    @Test
    fun networkFailureKeepsBothValues() = runTest {
        c.pair(Fixtures.URL, Fixtures.CODE)
        server.offline = true
        assertEquals(true to true, c.setPrivacy(false, false), "失敗時回傳實際（未改變）的值")
        assertTrue(c.pairing!!.rider.heartRateShared)
        assertTrue(c.pairing!!.rider.powerShared)
        assertFalse(c.shareMetricsPending.value)
    }

    @Test
    fun legacyRiderWithoutNewFieldsFallsBackToShareMetrics() {
        // 舊伺服器／舊存檔的 Rider：沒有 shareHeartRate、sharePower 兩欄
        val json = ContractJson.encodeToString(Rider.serializer(), Fixtures.rider().copy(shareMetrics = false))
        assertFalse(json.contains("shareHeartRate"))
        assertFalse(json.contains("sharePower"))
        val r = ContractJson.decodeFromString(Rider.serializer(), json)
        assertFalse(r.heartRateShared)
        assertFalse(r.powerShared)
    }

    @Test
    fun snapshotSyncsSplitFlags() = runTest {
        c.pair(Fixtures.URL, Fixtures.CODE)
        c.onSnapshot(Fixtures.snapshot(server.event, server.rider.copy(shareHeartRate = true, sharePower = false, shareMetrics = false), clock.now))
        assertFalse(c.pairing!!.rider.powerShared)
        assertTrue(c.pairing!!.rider.heartRateShared)
    }

    @Test
    fun legacySetShareMetricsUpdatesBoth() = runTest {
        c.pair(Fixtures.URL, Fixtures.CODE)
        c.setShareMetrics(false)
        assertFalse(c.pairing!!.rider.heartRateShared)
        assertFalse(c.pairing!!.rider.powerShared)
    }
}
