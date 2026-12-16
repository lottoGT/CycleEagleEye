package com.cgel.karoo.core

import kotlin.random.Random
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class TelemetryBufferTest {
    private fun r(ts: Long) = TelemetryReport(ts = ts, lat = 0.0, lng = 0.0)

    @Test
    fun dropsOldestWhenFull() {
        val b = TelemetryBuffer(capacity = 3)
        (1L..5L).forEach { b.add(r(it)) }
        assertEquals(3, b.size)
        assertEquals(2, b.dropped)
        assertEquals(listOf(3L, 4L, 5L), b.peekOldest(10).map { it.ts })
    }

    @Test
    fun removeSentOnlyRemovesWhatIsStillAtTheFront() {
        val b = TelemetryBuffer(capacity = 3)
        (1L..3L).forEach { b.add(r(it)) }
        val batch = b.peekOldest(2) // 1, 2
        // 上傳期間又來兩筆，1、2 被擠掉
        b.add(r(4)); b.add(r(5))
        b.removeSent(batch)
        assertEquals(listOf(3L, 4L, 5L), b.peekOldest(10).map { it.ts })
    }

    @Test
    fun removeSentRemovesTheBatch() {
        val b = TelemetryBuffer()
        (1L..60L).forEach { b.add(r(it)) }
        b.removeSent(b.peekOldest(50))
        assertEquals((51L..60L).toList(), b.peekOldest(50).map { it.ts })
    }
}

class BackoffTest {
    private val noJitter = object : Random() {
        override fun nextBits(bitCount: Int) = 0
        override fun nextDouble() = 0.5
    }

    @Test
    fun growsExponentiallyAndCaps() {
        val b = Backoff(baseMs = 2_000, maxMs = 60_000, random = noJitter)
        val delays = List(8) { b.nextDelayMs() }
        assertEquals(listOf(2_000L, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000, 60_000), delays)
        b.reset()
        assertEquals(2_000, b.nextDelayMs())
    }

    @Test
    fun jitterStaysWithinTwentyPercentAndUnderMax() {
        val b = Backoff(baseMs = 2_000, maxMs = 60_000, random = Random(42))
        repeat(50) {
            val d = b.nextDelayMs()
            assertTrue(d in 1_600..60_000, "delay $d")
        }
    }
}

class TelemetrySamplerTest {
    private fun sampler() = TelemetrySampler(staleMs = 5_000, locationStaleMs = 10_000).apply { accepting = true }

    @Test
    fun noLocationMeansNoReport() {
        val s = sampler()
        s.onHeartRate(140.0, 0)
        assertNull(s.sample(1_000))
    }

    @Test
    fun missingSensorsStayNullNotZero() {
        val s = sampler()
        s.onLocation(25.0, 121.0, null, 0)
        val r = assertNotNull(s.sample(500))
        assertNull(r.hrBpm)
        assertNull(r.powerW)
        assertNull(r.cadenceRpm)
        assertNull(r.speedMps)
        assertNull(r.eleM)
        assertNull(r.headingDeg)
        assertEquals(TelemetrySource.KAROO, r.source)
    }

    @Test
    fun includesFreshReadingsAndRounds() {
        val s = sampler()
        s.onLocation(25.0, 121.0, -90.0, 0)
        s.onHeartRate(141.6, 0)
        s.onPower(250.4, 0)
        s.onCadence(90.0, 0)
        s.onSpeed(8.3, 0)
        s.onElevation(12.5, 0)
        s.onAccuracy(4.0, 0)
        val r = assertNotNull(s.sample(1_000))
        assertEquals(142, r.hrBpm)
        assertEquals(250, r.powerW)
        assertEquals(90, r.cadenceRpm)
        assertEquals(8.3, r.speedMps)
        assertEquals(270.0, r.headingDeg)
        assertEquals(12.5, r.eleM)
        assertEquals(4.0, r.accuracyM)
        assertEquals(1_000, r.ts)
    }

    @Test
    fun staleSensorsAreDropped() {
        val s = sampler()
        s.onHeartRate(140.0, 0)
        s.onLocation(25.0, 121.0, null, 8_000)
        val r = assertNotNull(s.sample(8_000))
        assertNull(r.hrBpm, "心率帶 8 秒沒更新就不送")
        assertNull(s.sample(19_000), "定位 11 秒沒更新就不送")
    }

    @Test
    fun outOfContractValuesAreDropped() {
        val s = sampler()
        s.onLocation(25.0, 121.0, null, 0)
        s.onHeartRate(5.0, 0)
        s.onPower(-3.0, 0)
        s.onCadence(Double.NaN, 0)
        val r = assertNotNull(s.sample(0))
        assertNull(r.hrBpm)
        assertNull(r.powerW)
        assertNull(r.cadenceRpm)
    }

    @Test
    fun sensorDisconnectClearsValue() {
        val s = sampler()
        s.onLocation(25.0, 121.0, null, 0)
        s.onHeartRate(140.0, 0)
        s.onHeartRate(null, 100)
        assertNull(assertNotNull(s.sample(200)).hrBpm)
    }

    @Test
    fun notAcceptingIgnoresInputAndClears() {
        val s = sampler()
        s.onLocation(25.0, 121.0, null, 0)
        s.accepting = false
        assertNull(s.sample(0))
        s.onLocation(25.0, 121.0, null, 0)
        s.accepting = true
        assertNull(s.sample(0), "停止期間收到的定位不能留下來")
    }

    @Test
    fun headingNormalization() {
        assertEquals(0.0, TelemetrySampler.normalizeHeading(360.0))
        assertEquals(180.0, TelemetrySampler.normalizeHeading(-180.0))
        assertEquals(45.0, TelemetrySampler.normalizeHeading(405.0))
        assertNull(TelemetrySampler.normalizeHeading(Double.NaN))
    }
}
