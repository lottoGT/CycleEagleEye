package com.cgel.karoo.core

import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.random.Random

/**
 * 斷線時的記憶體暫存。滿了就丟最舊的：觀戰室要的是「現在在哪」，舊點的價值最低。
 * 預設 1200 筆 ≈ 每 2.5 秒一筆的 50 分鐘。
 */
class TelemetryBuffer(val capacity: Int = 1200) {
    init {
        require(capacity > 0)
    }

    private val items = ArrayDeque<TelemetryReport>()

    /** 因為滿了而被丟掉的筆數（累計） */
    var dropped: Long = 0
        private set

    val size: Int @Synchronized get() = items.size

    @Synchronized
    fun add(report: TelemetryReport) {
        if (items.size >= capacity) {
            items.removeFirst()
            dropped++
        }
        items.addLast(report)
    }

    /** 取最舊的 n 筆，不移除；上傳成功後再呼叫 [removeOldest]。 */
    @Synchronized
    fun peekOldest(n: Int): List<TelemetryReport> = items.take(n)

    /**
     * 移除已送出的那批。暫存在上傳期間可能因為滿了而先丟掉最舊的幾筆，
     * 所以比對內容，只移除仍在最前面的那些，避免誤刪新資料。
     */
    @Synchronized
    fun removeSent(sent: List<TelemetryReport>) {
        val sentSet = sent.toHashSet()
        while (items.isNotEmpty() && items.first() in sentSet) items.removeFirst()
    }

    @Synchronized
    fun clear() = items.clear()
}

/** 指數退避加抖動，避免一群車錶在恢復連線的同一秒一起重送。 */
class Backoff(
    private val baseMs: Long = 2_000,
    private val maxMs: Long = 60_000,
    private val random: Random = Random.Default,
) {
    var failures: Int = 0
        private set

    fun reset() {
        failures = 0
    }

    /** 記一次失敗，回傳下次重試前要等的毫秒數。 */
    fun nextDelayMs(): Long {
        failures++
        val exp = baseMs * (1L shl min(failures - 1, 16))
        val capped = min(exp, maxMs)
        val jitter = 0.8 + random.nextDouble() * 0.4 // ±20%
        return min((capped * jitter).toLong(), maxMs)
    }
}

/**
 * 保存各感測器最新的讀數與收到的時間，每次取樣組成一筆 [TelemetryReport]。
 * 超過 [staleMs] 沒更新的欄位（感測器斷了）就不送，不沿用舊值、更不補 0。
 */
class TelemetrySampler(
    private val staleMs: Long = 5_000,
    private val locationStaleMs: Long = 10_000,
) {
    private class Reading<T>(val value: T, val at: Long)

    private data class Fix(val lat: Double, val lng: Double, val headingDeg: Double?)

    @Volatile private var location: Reading<Fix>? = null
    @Volatile private var accuracyM: Reading<Double>? = null
    @Volatile private var eleM: Reading<Double>? = null
    @Volatile private var speedMps: Reading<Double>? = null
    @Volatile private var hrBpm: Reading<Int>? = null
    @Volatile private var powerW: Reading<Int>? = null
    @Volatile private var cadenceRpm: Reading<Int>? = null

    /** false 時忽略所有輸入（活動結束後即使還有遲到的感測器回呼也不收）。 */
    @Volatile var accepting: Boolean = false
        set(value) {
            field = value
            if (!value) clear()
        }

    fun onLocation(lat: Double, lng: Double, headingDeg: Double?, at: Long) {
        if (!accepting) return
        if (!lat.isFinite() || !lng.isFinite() || lat !in -90.0..90.0 || lng !in -180.0..180.0) return
        location = Reading(Fix(lat, lng, headingDeg?.let(::normalizeHeading)), at)
    }

    fun onAccuracy(m: Double?, at: Long) {
        if (accepting) accuracyM = m?.takeIf { it.isFinite() && it >= 0 }?.let { Reading(it, at) }
    }

    fun onElevation(m: Double?, at: Long) {
        if (accepting) eleM = m?.takeIf { it.isFinite() && it in -500.0..9000.0 }?.let { Reading(it, at) }
    }

    fun onSpeed(mps: Double?, at: Long) {
        if (accepting) speedMps = mps?.takeIf { it.isFinite() && it >= 0 && it < 50 }?.let { Reading(it, at) }
    }

    fun onHeartRate(bpm: Double?, at: Long) {
        if (accepting) hrBpm = bpm?.toIntIn(20..250)?.let { Reading(it, at) }
    }

    fun onPower(w: Double?, at: Long) {
        if (accepting) powerW = w?.toIntIn(0..2500)?.let { Reading(it, at) }
    }

    fun onCadence(rpm: Double?, at: Long) {
        if (accepting) cadenceRpm = rpm?.toIntIn(0..250)?.let { Reading(it, at) }
    }

    /** 沒有夠新的定位就回傳 null（不送沒有位置的遙測）。 */
    fun sample(now: Long): TelemetryReport? {
        if (!accepting) return null
        val fix = location?.takeIf { now - it.at <= locationStaleMs } ?: return null
        fun <T> Reading<T>?.fresh(): T? = this?.takeIf { now - it.at <= staleMs }?.value
        return TelemetryReport(
            ts = now,
            lat = fix.value.lat,
            lng = fix.value.lng,
            eleM = eleM.fresh(),
            speedMps = speedMps.fresh(),
            headingDeg = fix.value.headingDeg,
            accuracyM = accuracyM.fresh(),
            hrBpm = hrBpm.fresh(),
            powerW = powerW.fresh(),
            cadenceRpm = cadenceRpm.fresh(),
            source = TelemetrySource.KAROO,
        )
    }

    fun clear() {
        location = null
        accuracyM = null
        eleM = null
        speedMps = null
        hrBpm = null
        powerW = null
        cadenceRpm = null
    }

    private fun Double.toIntIn(range: IntRange): Int? {
        if (!isFinite()) return null
        val v = roundToInt()
        return v.takeIf { it in range }
    }

    companion object {
        /** Karoo 的方向是 -180..180（-90 = 西），契約要 0..360。 */
        fun normalizeHeading(deg: Double): Double? {
            if (!deg.isFinite()) return null
            val m = ((deg % 360.0) + 360.0) % 360.0
            return if (m == 360.0) 0.0 else m
        }
    }
}
