package com.cgel.karoo.core

import java.util.Locale
import kotlin.math.abs
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt

/**
 * 功率區間（Coggan 7 區，依 FTP 的 55 / 75 / 90 / 105 / 120 / 150% 切分）。
 * 色碼對齊設計稿 mockup-ecg.html：灰、藍、綠、黃、橘、紅、紫。
 */
enum class PowerZone(
    val number: Int,
    val label: String,
    val zhName: String,
    val minRatio: Double,
    val maxRatio: Double?,
    val colorArgb: Int,
) {
    Z1(1, "Z1", "恢復", 0.0, 0.55, 0xFF9E9E9E.toInt()),
    Z2(2, "Z2", "耐力", 0.55, 0.75, 0xFF1E88E5.toInt()),
    Z3(3, "Z3", "節奏", 0.75, 0.90, 0xFF43A047.toInt()),
    Z4(4, "Z4", "閾值", 0.90, 1.05, 0xFFF9C80E.toInt()),
    Z5(5, "Z5", "VO2", 1.05, 1.20, 0xFFFB8C00.toInt()),
    Z6(6, "Z6", "無氧", 1.20, 1.50, 0xFFE53935.toInt()),
    Z7(7, "Z7", "衝刺", 1.50, null, 0xFF8E24AA.toInt()),
    ;

    /** 標頭色塊標籤，例：「Z4 閾值」。 */
    val chipLabel: String
        get() = "$label $zhName"

    /** Z7 紫底用白字確保對比，其餘沿用深色字對齊設計稿。 */
    val useLightChipText: Boolean
        get() = this == Z7

    /** 該區間上下限瓦數文字，例：「225–263 W」；Z7 為「375 W 以上」。沒有有效 FTP 回傳 null。 */
    fun rangeText(ftpW: Double?, compact: Boolean = false): String? {
        if (ftpW == null || !ftpW.isFinite() || ftpW <= 0.0) return null
        val lo = (ftpW * minRatio).roundToInt()
        val hiRatio = maxRatio ?: return if (compact) "$lo+" else "$lo W 以上"
        val hi = (ftpW * hiRatio).roundToInt()
        return "$lo\u2013$hi" + if (compact) "" else " W"
    }

    companion object {
        /** 走勢圖 Y 軸頂端對應的 FTP 倍數（200% FTP）。 */
        const val TRACE_MAX_RATIO = 2.0

        fun of(powerW: Double?, ftpW: Double?): PowerZone? {
            if (powerW == null || ftpW == null) return null
            if (!powerW.isFinite() || !ftpW.isFinite() || ftpW <= 0.0 || powerW < 0.0) return null
            val ratio = powerW / ftpW
            return when {
                ratio < 0.55 -> Z1
                ratio < 0.75 -> Z2
                ratio < 0.90 -> Z3
                ratio < 1.05 -> Z4
                ratio < 1.20 -> Z5
                ratio < 1.50 -> Z6
                else -> Z7
            }
        }

        /**
         * 6 條區間內部分界線的瓦數（Z1/Z2 到 Z6/Z7，依 FTP 四捨五入）。
         * 沒有有效 FTP 回傳 null。
         */
        fun boundaryWatts(ftpW: Double?): List<Int>? {
            if (ftpW == null || !ftpW.isFinite() || ftpW <= 0.0) return null
            return entries.drop(1).map { (ftpW * it.minRatio).roundToInt() }
        }

        /**
         * 走勢圖分段線性 Y 軸比例 0.0..1.0（每個區間等高 1/7，超過 200% FTP 夾在 1.0）。
         * 0.0 在底端、1.0 在頂端。沒有有效功率或 FTP 回傳 null。
         */
        fun piecewiseFraction(powerW: Double?, ftpW: Double?): Double? {
            if (powerW == null || ftpW == null) return null
            if (!powerW.isFinite() || !ftpW.isFinite() || ftpW <= 0.0 || powerW < 0.0) return null
            val ratio = (powerW / ftpW).coerceIn(0.0, TRACE_MAX_RATIO)
            for (zone in entries) {
                val upper = zone.maxRatio ?: TRACE_MAX_RATIO
                if (ratio < upper || zone == Z7) {
                    val within = ((ratio - zone.minRatio) / (upper - zone.minRatio)).coerceIn(0.0, 1.0)
                    return ((zone.ordinal + within) / entries.size.toDouble()).coerceIn(0.0, 1.0)
                }
            }
            return 1.0
        }
    }
}

/**
 * 來自 Karoo UserProfile 的單一心率區間（bpm，上下限皆包含）。
 */
data class HrZoneRange(
    val minBpm: Int,
    val maxBpm: Int,
)

/**
 * 5 區心率顏色（Z1 灰、Z2 藍、Z3 綠、Z4 橘、Z5 紅，與功率錶色系一致，白底與深色底皆保持高對比）。
 * 優先採用 Karoo UserProfile 設定的 heartRateZones；沒有設定區間時以 maxHr 百分比（60/70/80/90%）估算；
 * 連 maxHr 都沒有時回傳 null（不上色）。
 */
enum class HeartRateZone(
    val number: Int,
    val label: String,
    val lightColorArgb: Int,
    val darkColorArgb: Int,
) {
    Z1(1, "Z1", 0xFF6B7280.toInt(), 0xFF9CA3AF.toInt()),
    Z2(2, "Z2", 0xFF2563EB.toInt(), 0xFF60A5FA.toInt()),
    Z3(3, "Z3", 0xFF16A34A.toInt(), 0xFF4ADE80.toInt()),
    Z4(4, "Z4", 0xFFEA580C.toInt(), 0xFFFB923C.toInt()),
    Z5(5, "Z5", 0xFFDC2626.toInt(), 0xFFF87171.toInt()),
    ;

    fun colorArgb(isDark: Boolean): Int = if (isDark) darkColorArgb else lightColorArgb

    companion object {
        fun of(
            hrBpm: Int?,
            zones: List<HrZoneRange> = emptyList(),
            maxHr: Int? = null,
        ): HeartRateZone? {
            if (hrBpm == null || hrBpm !in 20..250) return null
            val validZones = zones
                .filter { it.minBpm >= 0 && it.maxBpm > 0 && it.maxBpm >= it.minBpm }
                .sortedBy { it.minBpm }
            if (validZones.size >= 2) {
                val idx = if (hrBpm < validZones.first().minBpm) {
                    0
                } else {
                    validZones.indexOfLast { hrBpm >= it.minBpm }.coerceAtLeast(0)
                }
                val mapped = if (validZones.size == entries.size) {
                    idx
                } else {
                    ((idx.toDouble() / validZones.lastIndex.toDouble()) * (entries.size - 1))
                        .roundToInt()
                        .coerceIn(0, entries.lastIndex)
                }
                return entries[mapped]
            }
            if (maxHr == null || maxHr <= 0) return null
            val ratio = hrBpm.toDouble() / maxHr.toDouble()
            return when {
                ratio < 0.60 -> Z1
                ratio < 0.70 -> Z2
                ratio < 0.80 -> Z3
                ratio < 0.90 -> Z4
                else -> Z5
            }
        }
    }
}

/**
 * 3 秒平均功率。沒有功率計或超過視窗沒有新讀數時回傳 null（不可估算）。
 */
class RollingPower3s(private val windowMs: Long = 3_000L) {
    private data class Sample(val watts: Double, val atMs: Long)

    private val samples = ArrayDeque<Sample>()

    @Synchronized
    fun add(watts: Double, atMs: Long) {
        if (!watts.isFinite() || watts < 0.0 || watts > MAX_POWER_W) return
        if (samples.isNotEmpty() && atMs < samples.last().atMs) {
            samples.clear()
        }
        samples.addLast(Sample(watts, atMs))
        pruneLocked(atMs)
    }

    @Synchronized
    fun average(nowMs: Long): Double? {
        pruneLocked(nowMs)
        if (samples.isEmpty()) return null
        var sum = 0.0
        for (s in samples) sum += s.watts
        return sum / samples.size
    }

    @Synchronized
    fun clear() {
        samples.clear()
    }

    private fun pruneLocked(nowMs: Long) {
        while (samples.isNotEmpty() && nowMs - samples.first().atMs >= windowMs) {
            samples.removeFirst()
        }
    }

    companion object {
        private const val MAX_POWER_W = 2500.0
    }
}

/**
 * 單圈標準化功率（Lap NP）：
 * 30 秒滾動平均的四次方平均開四次方根；未滿 30 秒或沒有功率計時回傳 null，Lap 時呼叫 [resetLap] 重算。
 */
class LapNpCalculator(private val rollingSeconds: Int = 30) {
    init {
        require(rollingSeconds > 0)
    }

    private val window = ArrayDeque<Double>(rollingSeconds)
    private var windowSum = 0.0
    private var sumFourth = 0.0
    private var countFourth = 0L
    private var lastSecondBucket: Long? = null

    /** 直接加入一筆 1 秒取樣（適合 1 Hz 來源與單元測試）。 */
    @Synchronized
    fun addSample(watts: Double) {
        if (!watts.isFinite() || watts < 0.0 || watts > MAX_POWER_W) return
        if (window.size == rollingSeconds) {
            windowSum -= window.removeFirst()
        }
        window.addLast(watts)
        windowSum += watts
        if (window.size == rollingSeconds) {
            val avg30 = windowSum / rollingSeconds
            sumFourth += avg30 * avg30 * avg30 * avg30
            countFourth++
        }
    }

    /** 帶時間戳的感測器回呼：每秒最多計入一筆，避免高頻率回呼膨脹取樣。 */
    @Synchronized
    fun addSample(watts: Double, atMs: Long) {
        if (!watts.isFinite() || watts < 0.0 || watts > MAX_POWER_W) return
        val sec = Math.floorDiv(atMs, 1000L)
        val prev = lastSecondBucket
        if (prev != null && sec <= prev) return
        lastSecondBucket = sec
        addSample(watts)
    }

    @Synchronized
    fun currentNp(): Double? {
        if (countFourth == 0L) return null
        return (sumFourth / countFourth).pow(0.25)
    }

    @Synchronized
    fun resetLap() {
        window.clear()
        windowSum = 0.0
        sumFourth = 0.0
        countFourth = 0L
        lastSecondBucket = null
    }

    companion object {
        private const val MAX_POWER_W = 2500.0
    }
}

/**
 * 90 秒功率走勢環形緩衝（每秒 1 點）：
 * - 同一秒內若有多筆回呼取平均；0 W 滑行保留為 0.0。
 * - 沒有讀數的秒數回傳 null（留空白，不補 0、不內插）。
 * - 畫面更新略早於 1 Hz 感測器回呼（< 1.5 秒）時對齊最後一筆秒桶，避免最右端閃爍缺格。
 */
class PowerTraceBuffer(val capacitySeconds: Int = DEFAULT_SECONDS) {
    init {
        require(capacitySeconds > 0)
    }

    private val bucketSec = LongArray(capacitySeconds) { Long.MIN_VALUE }
    private val bucketSum = DoubleArray(capacitySeconds)
    private val bucketCount = IntArray(capacitySeconds)
    private var lastSampleSec: Long = Long.MIN_VALUE
    private var lastSampleAtMs: Long = Long.MIN_VALUE

    @Synchronized
    fun add(watts: Double, atMs: Long) {
        if (!watts.isFinite() || watts < 0.0 || watts > MAX_POWER_W) return
        val sec = Math.floorDiv(atMs, 1_000L)
        if (lastSampleSec != Long.MIN_VALUE && sec < lastSampleSec) {
            clear()
        }
        val idx = Math.floorMod(sec, capacitySeconds)
        if (bucketSec[idx] != sec) {
            bucketSec[idx] = sec
            bucketSum[idx] = watts
            bucketCount[idx] = 1
        } else {
            bucketSum[idx] += watts
            bucketCount[idx] += 1
        }
        lastSampleSec = sec
        lastSampleAtMs = atMs
    }

    /** 回傳長度 [capacitySeconds] 的清單，索引 0 是最早、最後一格是「現在」；缺秒為 null。 */
    @Synchronized
    fun snapshot(nowMs: Long): List<Double?> {
        val nowSec = Math.floorDiv(nowMs, 1_000L)
        val endSec = if (
            lastSampleSec != Long.MIN_VALUE &&
            nowSec == lastSampleSec + 1L &&
            nowMs >= lastSampleAtMs &&
            nowMs - lastSampleAtMs < JITTER_GRACE_MS
        ) {
            lastSampleSec
        } else {
            nowSec
        }
        val startSec = endSec - (capacitySeconds - 1)
        return List(capacitySeconds) { i ->
            val sec = startSec + i
            val idx = Math.floorMod(sec, capacitySeconds)
            if (bucketSec[idx] == sec && bucketCount[idx] > 0) {
                bucketSum[idx] / bucketCount[idx]
            } else {
                null
            }
        }
    }

    @Synchronized
    fun clear() {
        bucketSec.fill(Long.MIN_VALUE)
        bucketSum.fill(0.0)
        bucketCount.fill(0)
        lastSampleSec = Long.MIN_VALUE
        lastSampleAtMs = Long.MIN_VALUE
    }

    companion object {
        const val DEFAULT_SECONDS = 90
        private const val MAX_POWER_W = 2500.0
        private const val JITTER_GRACE_MS = 1_500L
    }
}

/**
 * 對應 Karoo `StreamState`（Idle / Searching / NotAvailable / Streaming），
 * 用來明確分辨「沒有功率感測器」與「有感測器但讀數是 0 W（滑行或靜止）」。
 */
enum class PowerStreamStatus {
    IDLE,
    SEARCHING,
    NOT_AVAILABLE,
    STREAMING,
}

/**
 * 以串流狀態管理 3 秒功率、90 秒走勢緩衝與單圈 NP：
 * - 非 [PowerStreamStatus.STREAMING]（無感測器、搜尋中、待機）一律視為沒有功率計，
 *   清空 3 秒視窗、不餵入單圈 NP 與走勢緩衝、回傳 null（畫面顯示「--」與「無功率」，絕不補 0）。
 * - [PowerStreamStatus.STREAMING] 且讀數有效（包含 0.0 W）才視為真實感測器數值。
 */
class PowerStreamTracker(
    private val rollingPower: RollingPower3s = RollingPower3s(),
    private val lapNp: LapNpCalculator = LapNpCalculator(),
    private val trace: PowerTraceBuffer = PowerTraceBuffer(),
) {
    @Volatile
    var status: PowerStreamStatus = PowerStreamStatus.IDLE
        private set

    val isSensorStreaming: Boolean
        get() = status == PowerStreamStatus.STREAMING

    @Synchronized
    fun onStreamState(newStatus: PowerStreamStatus, watts: Double?, atMs: Long, isRecording: Boolean) {
        status = newStatus
        if (newStatus != PowerStreamStatus.STREAMING) {
            rollingPower.clear()
            return
        }
        if (watts == null || !watts.isFinite() || watts < 0.0) {
            rollingPower.clear()
            return
        }
        rollingPower.add(watts, atMs)
        trace.add(watts, atMs)
        if (isRecording) {
            lapNp.addSample(watts, atMs)
        }
    }

    @Synchronized
    fun power3s(nowMs: Long): Double? {
        if (status != PowerStreamStatus.STREAMING) return null
        return rollingPower.average(nowMs)
    }

    @Synchronized
    fun powerTrace(nowMs: Long): List<Double?> {
        if (status != PowerStreamStatus.STREAMING) return List(trace.capacitySeconds) { null }
        return trace.snapshot(nowMs)
    }

    @Synchronized
    fun lapNp(): Double? {
        if (status == PowerStreamStatus.NOT_AVAILABLE) return null
        return lapNp.currentNp()
    }

    @Synchronized
    fun onLap() {
        lapNp.resetLap()
    }

    @Synchronized
    fun onRideIdle() {
        status = PowerStreamStatus.IDLE
        rollingPower.clear()
        lapNp.resetLap()
        trace.clear()
    }
}

enum class WindKind(val shortLabel: String, val fullLabel: String) {
    HEADWIND("逆", "逆風"),
    TAILWIND("順", "順風"),
    CROSSWIND("側", "側風"),
}

/**
 * 相對風向：
 * - [relativeFromDeg] = normalizeSigned(fromDeg - headingDeg)，範圍 (-180, 180]：
 *   0° = 正逆風、±180° = 正順風、+90° = 右側風、-90° = 左側風。
 * - [blowToScreenDeg] = 風在畫面上吹向的方向（0° = 向上/順風往前吹，180° = 向下/逆風迎面吹，210° = 往左下吹）。
 */
data class RelativeWind(
    val kind: WindKind,
    val relativeFromDeg: Double,
    val blowToScreenDeg: Double,
    val speedMps: Double?,
    val gustMps: Double?,
) {
    companion object {
        /** 速度低於此值（km/h）不判斷相對風向。 */
        const val MIN_SPEED_KPH = 3.0

        fun compute(
            fromDeg: Double?,
            headingDeg: Double?,
            speedKph: Double?,
            speedMps: Double? = null,
            gustMps: Double? = null,
        ): RelativeWind? {
            if (fromDeg == null || headingDeg == null || speedKph == null) return null
            if (!fromDeg.isFinite() || !headingDeg.isFinite() || !speedKph.isFinite()) return null
            if (speedKph < MIN_SPEED_KPH) return null

            val diff = normalizeSignedDeg(fromDeg - headingDeg)
            val absDiff = abs(diff)
            val kind = when {
                absDiff <= 45.0 -> WindKind.HEADWIND
                absDiff >= 135.0 -> WindKind.TAILWIND
                else -> WindKind.CROSSWIND
            }
            val blowTo = (((diff + 180.0) % 360.0) + 360.0) % 360.0
            return RelativeWind(
                kind = kind,
                relativeFromDeg = diff,
                blowToScreenDeg = if (blowTo == 360.0) 0.0 else blowTo,
                speedMps = speedMps?.takeIf { it.isFinite() && it >= 0.0 },
                gustMps = gustMps?.takeIf { it.isFinite() && it >= 0.0 },
            )
        }

        fun compute(wind: DashWind?, headingDeg: Double?, speedKph: Double?): RelativeWind? {
            if (wind == null) return null
            return compute(
                fromDeg = wind.fromDeg,
                headingDeg = headingDeg,
                speedKph = speedKph,
                speedMps = wind.speedMps,
                gustMps = wind.gustMps,
            )
        }

        /** 正規化角度差到 (-180.0, 180.0]。 */
        fun normalizeSignedDeg(deg: Double): Double {
            var d = ((deg % 360.0) + 360.0) % 360.0
            if (d > 180.0) d -= 360.0
            return if (d == -0.0) 0.0 else d
        }
    }
}

/** 儀表板各欄位文字格式。 */
object DashFormat {
    /** 例如「距第1名 1.2 km」、「領先第2名 300 m」。沒有差距資料時為「—」。 */
    fun gapText(gap: DashGap?): String {
        if (gap == null || !gap.meters.isFinite()) return "—"
        val dist = Format.distance(gap.meters.coerceAtLeast(0.0))
        return when (gap.to) {
            "leader" -> "距第1名 $dist"
            "second" -> "領先第2名 $dist"
            else -> "—"
        }
    }

    /** 功率錶角落用的精簡風向文字，例如「逆 4.2」。 */
    fun windCompactText(wind: RelativeWind?): String {
        if (wind == null) return "—"
        val spd = wind.speedMps ?: return wind.kind.shortLabel
        return "${wind.kind.shortLabel} ${String.format(Locale.ROOT, "%.1f", spd)}"
    }

    /** 整合欄位用：3 秒功率整數，無功率計時為「--」（絕不顯示 0）。 */
    fun power3sText(power3sW: Double?): String {
        if (power3sW == null || !power3sW.isFinite() || power3sW < 0.0) return "--"
        return power3sW.roundToInt().toString()
    }

    /** 單圈 NP 文字：一律寫「單圈NP」，放不下時用「Lap NP」，絕不縮寫成「NP」。 */
    fun lapNpText(lapNpW: Double?, shortLabel: Boolean = false): String {
        val label = if (shortLabel) "Lap NP" else "單圈NP"
        if (lapNpW == null || !lapNpW.isFinite() || lapNpW < 0.0) return "$label --"
        return "$label ${lapNpW.roundToInt()}"
    }

    /** 功率區間與單圈 NP（例：「Z4 · 單圈NP 231」，放不下時「Z4 · Lap NP 231」）。 */
    fun powerZoneAndNpText(zone: PowerZone?, lapNpW: Double?, shortLabel: Boolean = false): String {
        val np = lapNpText(lapNpW, shortLabel = shortLabel)
        return if (zone != null) "${zone.label} · $np" else np
    }

    /** 心率整數，無感測器或超出合理範圍為「--」。 */
    fun heartRateText(hrBpm: Int?): String =
        hrBpm?.takeIf { it in 20..250 }?.toString() ?: "--"

    /** 踏頻整數，無感測器或超出合理範圍為「--」。 */
    fun cadenceText(cadenceRpm: Int?): String =
        cadenceRpm?.takeIf { it in 0..250 }?.toString() ?: "--"

    /** 騎乘距離（km，未滿 100 km 顯示兩位小數、滿 100 km 一位小數），無資料為「--」。 */
    fun distanceKmText(distanceM: Double?): String {
        if (distanceM == null || !distanceM.isFinite() || distanceM < 0.0) return "--"
        val km = distanceM / 1000.0
        return if (km >= 100.0) {
            String.format(Locale.ROOT, "%.1f", km)
        } else {
            String.format(Locale.ROOT, "%.2f", km)
        }
    }

    /** 距離（km，一位小數），無資料為「--」。 */
    fun distanceKm1Decimal(distanceM: Double?): String {
        if (distanceM == null || !distanceM.isFinite() || distanceM < 0.0) return "--"
        return String.format(Locale.ROOT, "%.1f", distanceM / 1000.0)
    }

    /** 騎乘時間 H:MM:SS；無資料為「--:--」。 */
    fun rideTimeText(elapsedTimeMs: Long?): String {
        if (elapsedTimeMs == null || elapsedTimeMs < 0L) return "--:--"
        val totalSec = elapsedTimeMs / 1000L
        val hours = totalSec / 3600L
        val mins = (totalSec % 3600L) / 60L
        val secs = totalSec % 60L
        return String.format(Locale.ROOT, "%d:%02d:%02d", hours, mins, secs)
    }

    /** 單圈時間 MM:SS（滿一小時為 H:MM:SS）；無資料為「--」（不拿整趟時間頂替）。 */
    fun lapTimeText(lapElapsedTimeMs: Long?): String {
        if (lapElapsedTimeMs == null || lapElapsedTimeMs < 0L) return "--"
        val totalSec = lapElapsedTimeMs / 1000L
        val hours = totalSec / 3600L
        val mins = (totalSec % 3600L) / 60L
        val secs = totalSec % 60L
        return if (hours > 0L) {
            String.format(Locale.ROOT, "%d:%02d:%02d", hours, mins, secs)
        } else {
            String.format(Locale.ROOT, "%02d:%02d", mins, secs)
        }
    }

    /** 整合欄位用：時速 km/h 一位小數；無資料為「--」。 */
    fun speedKphOrDash(speedMps: Double?): String {
        if (speedMps == null || !speedMps.isFinite() || speedMps < 0.0) return "--"
        return String.format(Locale.ROOT, "%.1f", speedMps * 3.6)
    }

    /** 整合欄位用：坡度百分比一位小數（含 %）；無資料為「--」。 */
    fun gradeOrDash(gradePct: Double?): String {
        if (gradePct == null || !gradePct.isFinite()) return "--"
        val v = if (abs(gradePct) < 0.05) 0.0 else gradePct
        return String.format(Locale.ROOT, "%.1f%%", v)
    }

    /** 整合欄位用：坡度數值一位小數（不含 %，供數字與單位分開排版）；無資料為「--」。 */
    fun gradeValueOrDash(gradePct: Double?): String {
        if (gradePct == null || !gradePct.isFinite()) return "--"
        val v = if (abs(gradePct) < 0.05) 0.0 else gradePct
        return String.format(Locale.ROOT, "%.1f", v)
    }

    /** 全頁底部「距第 1 名」拆分為標籤、數值、單位。沒有資料時數值為「--」、單位為空。 */
    data class GapDisplay(val label: String, val value: String, val unit: String)

    fun gapDisplay(gap: DashGap?): GapDisplay {
        if (gap == null || !gap.meters.isFinite()) return GapDisplay("距第 1 名", "--", "")
        val label = when (gap.to) {
            "leader" -> "距第 1 名"
            "second" -> "領先第 2 名"
            else -> return GapDisplay("距第 1 名", "--", "")
        }
        val m = gap.meters.coerceAtLeast(0.0)
        return if (m >= 1000.0) {
            GapDisplay(label, String.format(Locale.ROOT, "%.1f", m / 1000.0), "km")
        } else {
            GapDisplay(label, m.roundToInt().toString(), "m")
        }
    }

    /** 整合欄位緊湊版距第一名文字（寬度不足時退回用），例「第1 -1.2km」／「領先 +300m」。 */
    fun gapCompactText(gap: DashGap?): String {
        if (gap == null || !gap.meters.isFinite()) return "--"
        val m = gap.meters.coerceAtLeast(0.0)
        val dist = if (m >= 1000.0) {
            String.format(Locale.ROOT, "%.1fkm", m / 1000.0)
        } else {
            "${m.roundToInt()}m"
        }
        return when (gap.to) {
            "leader" -> "第1 -$dist"
            "second" -> "領先 +$dist"
            else -> "--"
        }
    }

    /** 整合欄位完整版距第一名文字（無資料時為「--」）。 */
    fun gapOrDash(gap: DashGap?): String = if (gap == null) "--" else gapText(gap).let { if (it == "—") "--" else it }

    /**
     * 整合欄位極矮／窄格單行文字，例如「245W 32.4 1.2% 逆4.2」。
     * 無功率計時顯示「--W」（絕不顯示 0W）。
     */
    fun combinedSingleLine(
        power3sW: Double?,
        speedMps: Double?,
        gradePct: Double?,
        wind: RelativeWind?,
    ): String {
        val pStr = if (power3sW != null && power3sW.isFinite() && power3sW >= 0.0) {
            "${power3sW.roundToInt()}W"
        } else {
            "--W"
        }
        val spdStr = speedKphOrDash(speedMps)
        val gradeStr = if (gradePct != null && gradePct.isFinite()) {
            String.format(Locale.ROOT, "%.1f%%", gradePct)
        } else {
            "--%"
        }
        val windStr = when {
            wind == null -> "--"
            wind.speedMps != null -> "${wind.kind.shortLabel}${String.format(Locale.ROOT, "%.1f", wind.speedMps)}"
            else -> wind.kind.shortLabel
        }
        return "$pStr $spdStr $gradeStr $windStr"
    }
}

/**
 * 整合儀表板欄位（dash-combined）依格子像素尺寸切換版面：
 * - [TALL]：全頁版（標頭 + 90 秒功率走勢圖 + 2×2 四格 + 底部三欄，對應 Karoo 1 格滿頁 ~480×800 / 478×642）
 * - [COMPACT_HALF]：半頁版（精簡標頭 + 走勢圖 + 兩排指標，對應 478×405）
 * - [MAP_QUARTER]：地圖頁上方 474×191，功率與走勢圖並排，指標左右排列
 * - [SINGLE_LINE]：極矮或窄格（單行文字「245W 32.4 1.2% 逆4.2」）
 */
enum class CombinedDashLayout {
    TALL,
    COMPACT_HALF,
    MAP_QUARTER,
    SINGLE_LINE,
    ;

    companion object {
        const val MIN_TALL_HEIGHT_PX = 520
        const val MIN_HALF_HEIGHT_PX = 120
        const val MIN_MULTI_ROW_WIDTH_PX = 260

        fun select(widthPx: Int, heightPx: Int): CombinedDashLayout = when {
            widthPx < MIN_MULTI_ROW_WIDTH_PX || heightPx < MIN_HALF_HEIGHT_PX -> SINGLE_LINE
            heightPx >= MIN_TALL_HEIGHT_PX -> TALL
            heightPx in 150..260 -> MAP_QUARTER
            else -> COMPACT_HALF
        }
    }
}

/** 一格「儀表板＋聊天」欄位（dash-split）依格子尺寸決定的排版模式。 */
enum class SplitDashMode {
    /** 上半 50% 約騎儀表板 + 分隔線 + 下半 50% 大字聊天。 */
    SPLIT_50_50,
    /** 欄位太矮或太窄放不下上下兩區時，退回只顯示聊天以維持可讀性。 */
    CHAT_ONLY,
}

data class SplitDashGeometry(
    val mode: SplitDashMode,
    val dashHeightPx: Int,
    val dividerHeightPx: Int,
    val chatTopPx: Int,
    val chatHeightPx: Int,
    val dashLayout: CombinedDashLayout?,
)

object SplitDashLayout {
    /** 低於此高度（px）上下各半會小於 180px，退回只顯示聊天。 */
    const val MIN_SPLIT_HEIGHT_PX = 360
    const val MIN_SPLIT_WIDTH_PX = CombinedDashLayout.MIN_MULTI_ROW_WIDTH_PX
    const val DIVIDER_HEIGHT_PX = 4

    fun compute(widthPx: Int, heightPx: Int): SplitDashGeometry {
        val safeW = widthPx.coerceAtLeast(120)
        val safeH = heightPx.coerceAtLeast(64)
        if (safeW < MIN_SPLIT_WIDTH_PX || safeH < MIN_SPLIT_HEIGHT_PX) {
            return SplitDashGeometry(
                mode = SplitDashMode.CHAT_ONLY,
                dashHeightPx = 0,
                dividerHeightPx = 0,
                chatTopPx = 0,
                chatHeightPx = safeH,
                dashLayout = null,
            )
        }
        val dividerH = DIVIDER_HEIGHT_PX
        val dashH = (safeH - dividerH) / 2
        val chatTop = dashH + dividerH
        val chatH = safeH - chatTop
        return SplitDashGeometry(
            mode = SplitDashMode.SPLIT_50_50,
            dashHeightPx = dashH,
            dividerHeightPx = dividerH,
            chatTopPx = chatTop,
            chatHeightPx = chatH,
            dashLayout = CombinedDashLayout.select(safeW, dashH),
        )
    }
}

enum class StatusTone {
    OK,
    WARN,
    ERROR,
    MUTED,
    NEUTRAL,
}

data class StatusBarLeft(
    val text: String,
    val tone: StatusTone,
    val showingRideTime: Boolean,
    val showDot: Boolean,
)

/** 底部訊號中斷／異常警示條內容（正常上傳或未開始時回傳 null，不佔版面）。 */
data class StatusAlert(
    val text: String,
    val tone: StatusTone,
)

/**
 * 整合儀表板狀態列左側純函式：
 * - 每 5 秒在「上傳狀態」與「騎乘時間」間輪流切換；
 * - 矮格（[CombinedDashLayout.COMPACT_HALF]）提供將心率、踏頻併入左側的漸進精簡候選清單。
 */
object DashStatusBar {
    const val ALTERNATE_PERIOD_MS = 5_000L
    const val STALE_UPLOAD_MS = 30_000L

    /** 訊號中斷或配對異常時在底部顯示警示條；正常狀態回傳 null。 */
    fun alertBanner(state: SessionState, nowMs: Long, dashOffline: Boolean = false): StatusAlert? = when (state) {
        is SessionState.Uploading -> when {
            state.offline -> StatusAlert("離線暫存・訊號中斷", StatusTone.WARN)
            state.lastAcceptedAt != null && nowMs - state.lastAcceptedAt >= STALE_UPLOAD_MS -> {
                val ageSec = ((nowMs - state.lastAcceptedAt) / 1_000L).coerceAtLeast(0L)
                StatusAlert("訊號中斷・${ageSec} 秒未上傳", StatusTone.WARN)
            }
            dashOffline -> StatusAlert("離線中・無法連線伺服器", StatusTone.WARN)
            else -> null
        }
        is SessionState.Rejected -> StatusAlert("配對失效・需重新配對", StatusTone.ERROR)
        is SessionState.Ended -> StatusAlert("活動已結束", StatusTone.WARN)
        SessionState.Unpaired,
        is SessionState.Waiting,
        is SessionState.Finished,
        -> null
    }

    fun isRideTimePhase(nowMs: Long): Boolean =
        (Math.floorDiv(nowMs, ALTERNATE_PERIOD_MS) and 1L) == 1L

    fun leftSegment(
        state: SessionState,
        elapsedTimeMs: Long?,
        nowMs: Long,
        compact: Boolean = false,
    ): StatusBarLeft {
        if (isRideTimePhase(nowMs)) {
            return StatusBarLeft(
                text = DashFormat.rideTimeText(elapsedTimeMs),
                tone = StatusTone.NEUTRAL,
                showingRideTime = true,
                showDot = false,
            )
        }
        return when (state) {
            is SessionState.Uploading -> when {
                state.offline -> StatusBarLeft(
                    text = if (compact) "離線" else "離線暫存",
                    tone = StatusTone.WARN,
                    showingRideTime = false,
                    showDot = true,
                )
                state.lastAcceptedAt != null -> {
                    val ageSec = ((nowMs - state.lastAcceptedAt) / 1_000L).coerceAtLeast(0L)
                    StatusBarLeft(
                        text = if (compact) "${ageSec}秒前" else "已上傳 ${ageSec} 秒前",
                        tone = StatusTone.OK,
                        showingRideTime = false,
                        showDot = true,
                    )
                }
                else -> StatusBarLeft(
                    text = "上傳中",
                    tone = StatusTone.OK,
                    showingRideTime = false,
                    showDot = true,
                )
            }
            is SessionState.Waiting -> when (state.reason) {
                WaitReason.NOT_RECORDING -> StatusBarLeft("待開始", StatusTone.MUTED, false, false)
                WaitReason.BEFORE_WINDOW -> StatusBarLeft("未開跑", StatusTone.MUTED, false, false)
                WaitReason.NOT_LIVE -> StatusBarLeft("等待中", StatusTone.WARN, false, false)
            }
            SessionState.Unpaired -> StatusBarLeft("未配對", StatusTone.MUTED, false, false)
            is SessionState.Finished -> StatusBarLeft("已完騎", StatusTone.MUTED, false, false)
            is SessionState.Ended -> StatusBarLeft("已結束", StatusTone.MUTED, false, false)
            is SessionState.Rejected -> StatusBarLeft("重配對", StatusTone.ERROR, false, false)
        }
    }

    /**
     * 整合欄位狀態列中間距離文字（1 位小數）：
     * - 有活動路線總長時：「42.1 / 88.0 km」（尚未開始騎乘時「-- / 88.0 km」）
     * - 沒有路線（自由騎）時：「42.1 km」（尚未開始騎乘時「-- km」）
     */
    fun centerDistance(riddenM: Double?, totalRouteM: Double?): String {
        val ridden = if (riddenM != null && riddenM.isFinite() && riddenM >= 0.0) {
            String.format(Locale.ROOT, "%.1f", riddenM / 1000.0)
        } else {
            "--"
        }
        val total = if (totalRouteM != null && totalRouteM.isFinite() && totalRouteM > 0.0) {
            String.format(Locale.ROOT, "%.1f", totalRouteM / 1000.0)
        } else {
            null
        }
        return if (total != null) "$ridden / $total km" else "$ridden km"
    }

    /**
     * 矮格狀態列左側候選文字（由寬到窄，依可用寬度選第一個塞得下的）：
     * 1. `<狀態或時間> · <HR>♥ · <CAD>rpm`
     * 2. `<狀態或時間> · <HR>♥`
     * 3. `<狀態或時間>`
     */
    fun compactLeftCandidates(baseText: String, hrBpm: Int?, cadenceRpm: Int?): List<String> {
        val hrText = "${DashFormat.heartRateText(hrBpm)}♥"
        val cadText = "${DashFormat.cadenceText(cadenceRpm)}rpm"
        return listOf(
            "$baseText · $hrText · $cadText",
            "$baseText · $hrText",
            baseText,
        )
    }
}

/** 聊天訊息依發話者種類決定的列底色。 */
enum class ChatSenderBg {
    RIDER_BLUE,
    HOST_ORANGE,
    SPECTATOR_WHITE,
}

/** 聊天訊息左側粗線：機械故障紅線最優先，其次新訊息黃線，否則無。 */
enum class ChatLeftStripe {
    NONE,
    NEW_YELLOW,
    MECHANICAL_RED,
}

data class ChatRowStyle(
    val background: ChatSenderBg,
    val leftStripe: ChatLeftStripe,
    val boldName: Boolean,
    val mechanicalText: Boolean,
)

object ChatRowStyling {
    fun resolve(
        message: DashChatMessage,
        selfRiderName: String?,
        isHighlighted: Boolean,
    ): ChatRowStyle {
        val bg = when (message.kind) {
            "rider" -> ChatSenderBg.RIDER_BLUE
            "host" -> ChatSenderBg.HOST_ORANGE
            else -> ChatSenderBg.SPECTATOR_WHITE
        }
        val isMech = message.quickId == DashChatMessage.MECHANICAL_QUICK_ID
        val stripe = when {
            isMech -> ChatLeftStripe.MECHANICAL_RED
            isHighlighted -> ChatLeftStripe.NEW_YELLOW
            else -> ChatLeftStripe.NONE
        }
        val trimmedSelf = selfRiderName?.trim().orEmpty()
        val isSelf = message.kind == "rider" &&
            trimmedSelf.isNotEmpty() &&
            message.nickname.trim().equals(trimmedSelf, ignoreCase = true)
        return ChatRowStyle(
            background = bg,
            leftStripe = stripe,
            boldName = isSelf,
            mechanicalText = isMech,
        )
    }
}
