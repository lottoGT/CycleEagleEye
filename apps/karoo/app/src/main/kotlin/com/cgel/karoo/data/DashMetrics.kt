package com.cgel.karoo.data

import com.cgel.karoo.core.HrZoneRange
import com.cgel.karoo.core.PowerStreamStatus
import com.cgel.karoo.core.PowerStreamTracker
import kotlin.math.roundToInt

/** 本機騎乘儀表板需要的即時感測快照（只用於車錶畫面，不作上傳）。 */
data class DashLiveState(
    val power3sW: Double?,
    val powerTrace: List<Double?>,
    val isPowerConnected: Boolean,
    val lapNpW: Double?,
    val lapElapsedTimeMs: Long?,
    val speedMps: Double?,
    val gradePct: Double?,
    val headingDeg: Double?,
    val karooFtpW: Double?,
    val karooMaxHr: Int?,
    val karooHrZones: List<HrZoneRange>,
    val hrBpm: Int?,
    val cadenceRpm: Int?,
    val distanceM: Double?,
    val elapsedTimeMs: Long?,
)

/**
 * 集中管理儀表板欄位所需的本機感測數值：
 * - 3 秒平均功率與 90 秒功率走勢（以串流狀態分辨無功率計與 0W 讀數，無功率計為 null、不可估算）
 * - 單圈 NP（只在 Recording 時累計，Lap 時重算）與單圈時間（直接吃 Karoo 內建 ELAPSED_TIME_LAP）
 * - 即時時速、坡度（直接吃 Karoo 內建 ELEVATION_GRADE）、行進方向、Karoo UserProfile FTP
 * - 心率、踏頻、騎乘距離、騎乘時間（整合儀表板用）
 */
class DashMetrics(private val staleMs: Long = 5_000L) {
    private val powerTracker = PowerStreamTracker()

    @Volatile private var speedMps: Double? = null
    @Volatile private var speedAt: Long = 0L
    @Volatile private var gradePct: Double? = null
    @Volatile private var gradeAt: Long = 0L
    @Volatile private var headingDeg: Double? = null
    @Volatile private var headingAt: Long = 0L
    @Volatile private var karooFtpW: Double? = null
    @Volatile private var karooMaxHr: Int? = null
    @Volatile private var karooHrZones: List<HrZoneRange> = emptyList()
    @Volatile private var hrBpm: Int? = null
    @Volatile private var hrAt: Long = 0L
    @Volatile private var cadenceRpm: Int? = null
    @Volatile private var cadenceAt: Long = 0L
    @Volatile private var distanceM: Double? = null
    @Volatile private var elapsedTimeMs: Long? = null
    @Volatile private var lapElapsedTimeMs: Long? = null

    fun onPowerStream(status: PowerStreamStatus, watts: Double?, atMs: Long, isRecording: Boolean) {
        powerTracker.onStreamState(status, watts, atMs, isRecording)
    }

    fun onSpeed(mps: Double?, atMs: Long) {
        if (mps != null && mps.isFinite() && mps >= 0.0 && mps < 50.0) {
            speedMps = mps
            speedAt = atMs
        } else {
            speedMps = null
        }
    }

    fun onGrade(pct: Double?, atMs: Long) {
        if (pct != null && pct.isFinite() && pct in -60.0..60.0) {
            gradePct = pct
            gradeAt = atMs
        } else {
            gradePct = null
        }
    }

    fun onHeading(deg: Double?, atMs: Long) {
        if (deg != null && deg.isFinite()) {
            headingDeg = deg
            headingAt = atMs
        }
    }

    fun onHeartRate(bpm: Double?, atMs: Long) {
        val v = bpm?.takeIf { it.isFinite() }?.roundToInt()?.takeIf { it in 20..250 }
        if (v != null) {
            hrBpm = v
            hrAt = atMs
        } else {
            hrBpm = null
        }
    }

    fun onCadence(rpm: Double?, atMs: Long) {
        val v = rpm?.takeIf { it.isFinite() }?.roundToInt()?.takeIf { it in 0..250 }
        if (v != null) {
            cadenceRpm = v
            cadenceAt = atMs
        } else {
            cadenceRpm = null
        }
    }

    fun onDistance(meters: Double?) {
        distanceM = meters?.takeIf { it.isFinite() && it >= 0.0 }
    }

    fun onElapsedTime(ms: Double?) {
        elapsedTimeMs = ms?.takeIf { it.isFinite() && it >= 0.0 }?.toLong()
    }

    fun onLapElapsedTime(ms: Double?) {
        lapElapsedTimeMs = ms?.takeIf { it.isFinite() && it >= 0.0 }?.toLong()
    }

    fun onUserProfile(ftp: Int, maxHr: Int, heartRateZones: List<HrZoneRange>) {
        karooFtpW = ftp.takeIf { it > 0 }?.toDouble()
        karooMaxHr = maxHr.takeIf { it > 0 }
        karooHrZones = heartRateZones
    }

    fun onLap() {
        powerTracker.onLap()
        lapElapsedTimeMs = null
    }

    fun onRideIdle() {
        powerTracker.onRideIdle()
        distanceM = null
        elapsedTimeMs = null
        lapElapsedTimeMs = null
    }

    fun snapshot(nowMs: Long): DashLiveState {
        val freshSpeed = speedMps?.takeIf { nowMs - speedAt <= staleMs }
        val freshGrade = gradePct?.takeIf { nowMs - gradeAt <= staleMs }
        val freshHeading = headingDeg?.takeIf { nowMs - headingAt <= HEADING_STALE_MS }
        val freshHr = hrBpm?.takeIf { nowMs - hrAt <= staleMs }
        val freshCadence = cadenceRpm?.takeIf { nowMs - cadenceAt <= staleMs }
        return DashLiveState(
            power3sW = powerTracker.power3s(nowMs),
            powerTrace = powerTracker.powerTrace(nowMs),
            isPowerConnected = powerTracker.isSensorStreaming,
            lapNpW = powerTracker.lapNp(),
            lapElapsedTimeMs = lapElapsedTimeMs,
            speedMps = freshSpeed,
            gradePct = freshGrade,
            headingDeg = freshHeading,
            karooFtpW = karooFtpW,
            karooMaxHr = karooMaxHr,
            karooHrZones = karooHrZones,
            hrBpm = freshHr,
            cadenceRpm = freshCadence,
            distanceM = distanceM,
            elapsedTimeMs = elapsedTimeMs,
        )
    }

    companion object {
        private const val HEADING_STALE_MS = 15_000L
    }
}
